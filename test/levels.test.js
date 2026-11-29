const test = require('node:test');
const assert = require('node:assert/strict');

const S = require('../src/shared/settings.js');
const AT = require('../src/shared/abstract-time.js');
const P = require('../src/shared/presets.js');
const M = require('../src/shared/fakebar-math.js');

const D = S.DEFAULTS.display;
const defaults = () => S.merge(S.DEFAULTS, {});

// Old settings, upgraded and seen as a site sees them (they move onto each site since v11).
const migrated = (old) => S.forSite(S.merge(S.DEFAULTS, S.migrate(old)), 'youtube');

test('abstract-time: playlist sizes by level', () => {
  const t = (n, style) => AT.playlistCountText(n, style);
  assert.deepEqual([t(62, 'exact'), t(1, 'clock')], ['62 videos', '1 video']);
  assert.deepEqual([t(3, 'rounded'), t(8, 'rounded'), t(62, 'rounded'), t(38, 'rounded'), t(437, 'rounded'), t(1234, 'rounded')],
    ['A few videos', '~10 videos', '~60 videos', '~40 videos', '~450 videos', '~1200 videos']);
  assert.deepEqual([t(6, 'vague'), t(25, 'vague'), t(62, 'vague'), t(300, 'vague')], ['Short playlist', 'Medium playlist', 'Long playlist', 'Very long playlist']);
  assert.deepEqual([t(62, 'hidden'), t(0, 'rounded'), t(NaN, 'vague')], ['Playlist', 'Playlist', 'Playlist']);
});

test('abstract-time: playlist colours follow the four sizes, never at Blackout', () => {
  const on = { colorCode: true, colorScheme: 'heat' };
  const bg = (n, style, cfg = on) => AT.playlistCountColor(n, style, cfg)?.bg ?? null;
  assert.deepEqual([bg(6, 'rounded'), bg(25, 'vague'), bg(62, 'rounded'), bg(300, 'clock')], ['#bbf7d0', '#4ade80', '#fbbf24', '#f87171']);
  assert.equal(bg(62, 'hidden'), null); // "Playlist": a colour would give the size away
  assert.equal(bg(62, 'vague', { colorCode: false }), null);
  assert.equal(bg(0, 'vague'), null);
});

test('abstract-time: rounding', () => {
  assert.equal(AT.roundedText(23 * 60 + 47, 'normal'), '~25 min');
  assert.equal(AT.roundedText(4 * 60 + 12, 'normal'), '~4 min');
  assert.equal(AT.roundedText(92 * 60 + 5, 'normal'), '~1 hr 30 min');
  assert.equal(AT.roundedText(23 * 60 + 47, 'coarse'), '~20 min');
  assert.equal(AT.roundedText(10, 'normal'), '~1 min'); // never "~0"
  assert.equal(AT.humanize(7200), '2 hr');
});

test('abstract-time: word buckets, including junk-tolerance', () => {
  assert.equal(AT.formatDuration(120, 'vague', D), 'Short');
  assert.equal(AT.formatDuration(300, 'vague', D), 'Medium'); // max is exclusive
  assert.equal(AT.formatDuration(1427, 'vague', D), 'Long');
  assert.equal(AT.formatDuration(5 * 3600, 'vague', D), 'Very long');
  // Unsorted input, blank labels and missing "no limit" row.
  const odd = [{ max: 600, label: 'B' }, { max: 60, label: 'A' }, { max: 10, label: '  ' }];
  assert.equal(AT.bucketLabel(30, odd), 'A');
  assert.equal(AT.bucketLabel(9999, odd), 'B'); // beyond the last limit → last label
  assert.equal(AT.bucketLabel(5, 'nonsense'), null);
});

test('abstract-time: time left in every style', () => {
  const total = 1427;
  assert.equal(AT.formatTimeLeft(1400, total, 'exact', D), '0:27 left');
  assert.equal(AT.formatTimeLeft(1400, total, 'rounded', D), 'Under a minute left');
  assert.equal(AT.formatTimeLeft(100, total, 'vague', D), 'Under an hour');
  assert.equal(AT.formatTimeLeft(1300, total, 'vague', D), 'Nearly there');
  assert.equal(AT.formatTimeLeft(600, total, 'vague', D), 'Some time left');
  assert.equal(AT.formatTimeLeft(0, 2 * 3600, 'vague', D), 'Over an hour');
  assert.equal(AT.formatTimeLeft(100, total, 'acts', D), 'Act I');
  assert.equal(AT.formatTimeLeft(800, total, 'acts', D), 'Act II');
  assert.equal(AT.formatTimeLeft(1200, total, 'acts', D), 'Act III');
  assert.equal(AT.formatTimeLeft(100, total, 'off', D), null);
});

test('abstract-time: decoys are stable, noticeably off, and go both ways', () => {
  const real = 1427;
  const cfg = { ...D, decoyDrift: false };
  assert.equal(AT.decoySeconds(real, 'vid1', cfg), AT.decoySeconds(real, 'vid1', cfg));
  let shorter = 0;
  let longer = 0;
  for (let i = 0; i < 200; i++) {
    const d = AT.decoySeconds(real, 'vid' + i, cfg);
    const off = Math.abs(d - real) / real;
    // Between the smallest and largest error (give or take the few seconds of jitter).
    assert.ok(off > cfg.decoyMin - 0.03, `decoy too close: ${d}`);
    assert.ok(off < cfg.decoyMax + 0.03, `decoy too far: ${d}`);
    if (d < real) shorter++;
    else longer++;
  }
  assert.ok(shorter > 50 && longer > 50, `${shorter} shorter / ${longer} longer`);
  // The range is configurable: a narrow band keeps every decoy inside it.
  const band = { ...cfg, decoyMin: 0.7, decoyMax: 0.8 };
  for (let i = 0; i < 100; i++) {
    const off = Math.abs(AT.decoySeconds(real, 'vid' + i, band) - real) / real;
    assert.ok(off > 0.67 && off < 0.83, `outside the band: ${off}`);
  }
  // Defaults are 15–50%; junk or a reversed range is repaired rather than trusted.
  assert.deepEqual(AT.decoyRange(D), [0.15, 0.5]);
  assert.deepEqual(AT.decoyRange({ decoyMin: 0.6, decoyMax: 0.3 }), [0.3, 0.3]);
  assert.deepEqual(AT.decoyRange({ decoyMin: 'x', decoyMax: 5 }), [0.15, 0.9]);
  assert.deepEqual(AT.decoyRange({}), [0.15, 0.5]);
  // Very short videos never get their real length back.
  for (let i = 0; i < 50; i++) assert.notEqual(AT.decoySeconds(30, 's' + i, cfg), 30);
});

test('abstract-time: the decoy switch skews every style, and is a no-op when off', () => {
  const real = 1427;
  const on = { ...D, decoy: true, decoyDrift: false };
  const off = { ...D, decoy: false };
  const fake = AT.decoySeconds(real, 'abc', on);
  // Off: plain styles.
  assert.equal(AT.formatDuration(real, 'exact', off, 'abc'), '23:47');
  assert.equal(AT.formatDuration(real, 'rounded', off, 'abc'), '~25 min');
  // On: the same styles, worked out from the decoy length.
  assert.equal(AT.formatDuration(real, 'exact', on, 'abc'), AT.formatDuration(fake, 'exact', off));
  assert.notEqual(AT.formatDuration(real, 'exact', on, 'abc'), '23:47');
  assert.equal(AT.formatDuration(real, 'rounded', on, 'abc'), AT.roundedText(fake, 'normal'));
  assert.equal(AT.formatDuration(real, 'vague', on, 'abc'), AT.bucketLabel(fake, D.durationLabels));
  assert.equal(AT.formatDuration(real, 'hidden', on, 'abc'), null);
  // Time left follows the decoy total too.
  assert.equal(AT.formatTimeLeft(100, real, 'exact', on, 'abc'), AT.formatTimeLeft(100, fake, 'exact', off));
  assert.match(AT.formatTimeLeft(100, real, 'rounded', on, 'abc'), /^~.+ left$/);
  assert.ok(['Act I', 'Act II', 'Act III'].includes(AT.formatTimeLeft(real - 1, real, 'acts', on, 'abc')));
  // Thumbnail and player agree before playback starts.
  assert.equal(AT.formatDuration(real, 'exact', { ...D, decoy: true }, 'abc'), AT.formatPlayerTotal(0, real, 'exact', { ...D, decoy: true }, 'abc'));
});

test('abstract-time: drifting decoys move smoothly and the player total never goes below elapsed', () => {
  const real = 1427;
  const cfg = { ...D, decoy: true, decoyDrift: true, decoyDriftSeconds: 60 };
  const values = [];
  for (let t = 0; t <= real; t += 5) values.push(AT.decoySeconds(real, 'drift', cfg, t));
  assert.ok(new Set(values).size > 10, 'should change over time');
  for (let i = 1; i < values.length; i++) {
    assert.ok(Math.abs(values[i] - values[i - 1]) < real * 0.15, 'no sudden jumps');
  }
  for (let t = 0; t <= real; t += 30) {
    const shown = AT.formatPlayerTotal(t, real, 'exact', cfg, 'drift');
    const secs = shown.split(':').reduce((a, n) => a * 60 + Number(n), 0);
    assert.ok(secs >= Math.floor(t), `total ${shown} below elapsed ${t}`);
  }
  // Without drift, elapsed doesn't matter.
  const still = { ...cfg, decoyDrift: false };
  assert.equal(AT.decoySeconds(real, 'k', still, 0), AT.decoySeconds(real, 'k', still, 900));
});

test('abstract-time: an overrun decoy revises itself instead of running out early', () => {
  const real = 3600;
  const cfg = { ...D, decoy: true, decoyDrift: false, decoyMin: 0.3, decoyMax: 0.5 };
  // Find a video whose decoy is well short of the real length.
  const key = Array.from({ length: 50 }, (_, i) => 'k' + i).find((k) => AT.decoySeconds(real, k, cfg) < real * 0.75);
  assert.ok(key);
  let streak = 0;
  let longest = 0;
  for (let t = 0; t < real; t += 5) {
    const text = AT.formatTimeLeft(t, real, 'rounded', cfg, key);
    streak = text === 'Under a minute left' ? streak + 5 : 0;
    longest = Math.max(longest, streak);
  }
  assert.ok(longest <= 60, `"Under a minute left" lasted ${longest}s`);
});

test('fakebar: decoy ceiling equals the decoy length', () => {
  const cfg = { ...S.DEFAULTS.player, ...D, progressBar: 'decoy' };
  assert.equal(M.computeCeiling(1427, cfg, 'abc'), AT.decoySeconds(1427, 'abc', cfg, 0));
});

test('presets: three levels; defaults are Blackout; apply/detect/custom', () => {
  assert.deepEqual(P.PRESETS.map((p) => [p.id, p.level]), [['peek', 1], ['vague', 2], ['blackout', 3]]);
  const s = defaults();
  assert.equal(P.detect(s), 'blackout');
  for (const p of P.PRESETS) {
    const applied = P.apply(s, p.id);
    assert.equal(P.detect(applied), p.id);
    assert.equal(applied.preset, p.id);
  }
  const vague = P.apply(s, 'vague');
  assert.equal(vague.display.thumbnails, 'vague');
  assert.equal(vague.display.timeLeft, 'vague');
  const tweaked = S.setPath(vague, 'display.timeLeft', 'acts');
  assert.equal(P.detect(tweaked), 'custom');
  assert.deepEqual(P.differences(tweaked, 'vague'), ['display.timeLeft']);
  assert.equal(P.detect(P.apply(tweaked, 'vague')), 'vague');
});

test('presets: Decoy is a switch on levels 1 and 2, not a level', () => {
  const s = defaults();
  assert.equal(s.display.decoy, false);
  for (const id of ['peek', 'vague']) {
    const withDecoy = S.setPath(P.apply(s, id), 'display.decoy', true);
    assert.equal(P.detect(withDecoy), id, 'turning Decoy on keeps the level');
    assert.equal(P.showsLengths(withDecoy), true);
  }
  // Switching levels keeps the switch; at Blackout there is nothing to skew.
  const kept = P.apply(S.setPath(P.apply(s, 'peek'), 'display.decoy', true), 'vague');
  assert.equal(kept.display.decoy, true);
  assert.equal(P.showsLengths(P.apply(kept, 'blackout')), false);
  assert.ok(!P.PRESET_FIELDS.includes('display.decoy'));
  assert.ok(P.PRESETS.every((p) => !Object.values(p.patch).includes('decoy') || p.patch['player.progressBar'] === 'decoy'));
});

test('presets: levels leave tuning and rules alone, and patch only real settings', () => {
  let s = S.forSite(defaults(), 'youtube');
  s = S.setPath(s, 'display.durationLabels', [{ max: null, label: 'Whatever' }]);
  s = S.setPath(s, 'display.decoyMax', 0.6);
  s = S.setPath(s, 'display.colorCode', true);
  s = S.setPath(s, 'rules.unsure', 'reveal');
  for (const p of P.PRESETS) {
    const out = P.apply(s, p.id);
    assert.deepEqual(out.display.durationLabels, [{ max: null, label: 'Whatever' }]);
    assert.equal(out.display.decoyMax, 0.6);
    assert.equal(out.display.colorCode, true);
    assert.equal(out.rules.unsure, 'reveal');
    for (const path of Object.keys(p.patch)) assert.notEqual(S.getPath(S.DEFAULTS, path), undefined, path);
  }
});

test('settings: v3 → v4 moves thumbnail hiding into display and resets the playlist list', () => {
  const shown = migrated(({ version: 3, leaks: { thumbnails: false, playlistUpcoming: 1 } }));
  assert.equal(shown.display.thumbnails, 'exact');
  assert.equal(shown.leaks.thumbnails, undefined);
  assert.equal(shown.leaks.playlistUpcoming, 0);
  assert.equal(shown.version, S.SCHEMA_VERSION);
  const hidden = migrated(({ version: 3, leaks: { thumbnails: true, playlistUpcoming: 5 } }));
  assert.equal(hidden.display.thumbnails, 'hidden');
  assert.equal(hidden.leaks.playlistUpcoming, 5);
  assert.equal(S.barMode({ showBar: true, progressBar: 'decoy' }), 'decoy');
});

test('settings: v4 → v5 turns the Decoy level/style into the Decoy switch', () => {
  const v4 = {
    version: 4,
    preset: 'decoy',
    display: { thumbnails: 'decoy', playerTotal: 'decoy', timeLeft: 'decoy', decoyStyle: 'clock' },
  };
  const s = migrated((v4));
  assert.equal(s.display.decoy, true);
  assert.deepEqual([s.display.thumbnails, s.display.playerTotal, s.display.timeLeft], ['exact', 'exact', 'exact']);
  assert.equal(s.display.decoyStyle, undefined);
  assert.equal(s.preset, 'vague');
  const rounded = migrated(({ ...v4, display: { ...v4.display, decoyStyle: 'rounded' } }));
  assert.equal(rounded.display.thumbnails, 'rounded');
  // Settings that never used decoys are untouched.
  const plain = migrated(({ version: 4, preset: 'vague', display: { thumbnails: 'vague' } }));
  assert.equal(plain.display.decoy, false);
  assert.equal(plain.display.thumbnails, 'vague');
  assert.equal(plain.preset, 'vague');
});

test('settings: v5 → v6 turns the single decoy spread into a range', () => {
  // A hand-picked spread is kept as the largest error.
  const custom = migrated(({ version: 5, display: { decoySpread: 0.6 } }));
  assert.equal(custom.display.decoyMax, 0.6);
  assert.equal(custom.display.decoyMin, 0.21);
  assert.equal(custom.display.decoySpread, undefined);
  // The old default moves to the new, wider default.
  const stock = migrated(({ version: 5, display: { decoySpread: 0.35, decoy: true } }));
  assert.deepEqual([stock.display.decoyMin, stock.display.decoyMax], [0.15, 0.5]);
  assert.equal(stock.display.decoy, true);
  assert.equal(stock.display.colorCode, false);
  assert.equal(stock.version, S.SCHEMA_VERSION);
});

test('colour coding: off by default, one colour per word, short to long', () => {
  assert.equal(AT.durationColor(1427, D, 'k'), null);
  const on = { ...D, colorCode: true };
  const [short, medium, long, veryLong] = [252, 900, 1427, 5525].map((s) => AT.durationColor(s, on, 'k').bg);
  // Light green, green, amber, red.
  assert.deepEqual([short, medium, long, veryLong], AT.COLOR_SCHEMES.heat);
  // Same word, same colour.
  assert.equal(AT.durationColor(1300, on, 'k').bg, AT.durationColor(3000, on, 'k').bg);
  // Rounded and clock styles are coloured from the same table.
  assert.equal(AT.playerTotalColor(60, 1427, on, 'k').bg, long);
  // Another scheme, and an unknown one falls back.
  assert.equal(AT.durationColor(252, { ...on, colorScheme: 'viridis' }, 'k').bg, AT.COLOR_SCHEMES.viridis[0]);
  assert.equal(AT.durationColor(252, { ...on, colorScheme: 'nope' }, 'k').bg, short);
  // Text on the pill is always readable: dark on light colours, white on dark ones.
  assert.equal(AT.rampColor(0, 'heat').fg, '#0f0f0f');
  assert.equal(AT.rampColor(1, 'viridis').fg, '#ffffff');
  // Nothing to colour for junk input or an empty table.
  assert.equal(AT.durationColor(NaN, on, 'k'), null);
  assert.equal(AT.durationColor(600, { ...on, durationLabels: [] }, 'k'), null);
});

test('colour coding: time left uses its own words, acts have no colour', () => {
  const on = { ...D, colorCode: true };
  const total = 7200;
  const plenty = AT.timeLeftColor(100, total, 'vague', on, 'k').bg;
  const soon = AT.timeLeftColor(7100, total, 'vague', on, 'k').bg;
  assert.equal(soon, AT.COLOR_SCHEMES.heat[0]);
  assert.equal(plenty, AT.COLOR_SCHEMES.heat.at(-1));
  // The colour changes exactly when the word does.
  for (const t of [0, 3599, 3600, 3601, 5999, 6000, 6899, 6900, 7199]) {
    const here = AT.formatTimeLeft(t, total, 'vague', on, 'k');
    const next = AT.formatTimeLeft(t + 1, total, 'vague', on, 'k');
    const sameColor = AT.timeLeftColor(t, total, 'vague', on, 'k').bg === AT.timeLeftColor(t + 1, total, 'vague', on, 'k').bg;
    assert.equal(sameColor, here === next, `at ${t}s`);
  }
  assert.ok(AT.timeLeftColor(100, total, 'rounded', on, 'k'));
  assert.equal(AT.timeLeftColor(100, total, 'acts', on, 'k'), null);
  assert.equal(AT.timeLeftColor(100, total, 'off', on, 'k'), null);
});

test('colour coding: with Decoy on, the colour follows the decoy, never the real length', () => {
  const cfg = { ...D, colorCode: true, decoy: true, decoyDrift: false, decoyMin: 0.4, decoyMax: 0.9 };
  let differs = 0;
  for (let i = 0; i < 200; i++) {
    const key = 'c' + i;
    const real = 1100; // "Medium", close to the 20 min line
    const decoy = AT.decoySeconds(real, key, cfg);
    // The colour is the one a real video of the decoy's length would get...
    assert.deepEqual(AT.durationColor(real, cfg, key), AT.durationColor(decoy, { ...cfg, decoy: false }, key));
    // ...and it matches the word shown next to it.
    assert.equal(AT.formatDuration(real, 'vague', cfg, key), AT.formatDuration(decoy, 'vague', { ...cfg, decoy: false }, key));
    if (AT.durationColor(real, cfg, key).bg !== AT.durationColor(real, { ...cfg, decoy: false }, key).bg) differs++;
  }
  assert.ok(differs > 20, `colour gave the real length away: only ${differs} of 200 differ`);
  // Decoy or colours mean our own clock replaces the site's, even for the plain clock style.
  assert.equal(AT.replacesClock({ decoy: false, colorCode: false }), false);
  assert.equal(AT.replacesClock({ colorCode: true }), true);
  assert.equal(AT.replacesClock({ decoy: true }), true);
});

test('presets: Off sits before Rounding and only flips the master switch', () => {
  assert.deepEqual(P.LEVELS.map((l) => l.id), ['off', 'peek', 'vague', 'blackout']);
  assert.deepEqual(P.LEVELS.map((l) => l.level), [0, 1, 2, 3]);
  const vague = S.setPath(P.apply(defaults(), 'vague'), 'display.decoy', true);
  const off = P.choose(vague, 'off');
  assert.equal(off.enabled, false);
  assert.equal(P.current(off), 'off');
  // Nothing else changes, so the level and switches come back as they were.
  assert.deepEqual({ ...off, enabled: true }, vague);
  const back = P.choose(off, 'peek');
  assert.equal(back.enabled, true);
  assert.equal(P.current(back), 'peek');
  assert.equal(back.display.decoy, true);
  assert.equal(P.current(S.setPath(back, 'display.timeLeft', 'acts')), 'custom');
  // Off is not a preset: it never becomes the remembered level.
  assert.equal(P.byId('off'), null);
  assert.equal(off.preset, 'vague');
});

test('time left switch: hides time left at any level without changing the level', () => {
  const peek = P.apply(defaults(), 'peek');
  assert.equal(peek.display.showTimeLeft, true, 'on by default');
  const off = S.setPath(peek, 'display.showTimeLeft', false);
  assert.equal(P.detect(off), 'peek', 'not a preset field: the level stays');
  const cfg = { ...off.display };
  assert.equal(AT.formatTimeLeft(100, 1427, 'rounded', cfg, 'k'), null);
  assert.equal(AT.timeLeftColor(100, 1427, 'rounded', { ...cfg, colorCode: true }, 'k'), null);
  // The total is untouched, and the style is kept for when it comes back.
  assert.equal(AT.formatPlayerTotal(100, 1427, 'rounded', cfg, 'k'), '~25 min');
  assert.equal(off.display.timeLeft, 'rounded');
  assert.ok(AT.formatTimeLeft(100, 1427, 'rounded', peek.display, 'k'));
  // Switching levels keeps the switch; Blackout has no time left for it to hide.
  assert.equal(P.apply(off, 'vague').display.showTimeLeft, false);
  assert.equal(P.hasTimeLeft(P.apply(off, 'blackout')), false);
  assert.equal(P.hasTimeLeft(off), true);
  assert.equal(P.showsTimeLeft(off), false);
  // With time left as the only thing shown, switching it off means nothing is shown at all.
  let onlyLeft = S.setPath(P.apply(defaults(), 'blackout'), 'display.timeLeft', 'vague');
  assert.equal(P.showsLengths(onlyLeft), true);
  onlyLeft = S.setPath(onlyLeft, 'display.showTimeLeft', false);
  assert.equal(P.showsLengths(onlyLeft), false);
});

test('per site: each site remembers its own level, untouched sites start from their defaults', () => {
  let raw = defaults();
  // Vague on YouTube, Rounding on Twitch, from views of each site.
  raw = S.commitSite(raw, 'youtube', P.choose(S.forSite(raw, 'youtube'), 'vague', 'youtube'));
  raw = S.commitSite(raw, 'twitch', P.choose(S.forSite(raw, 'twitch'), 'peek', 'twitch'));
  assert.equal(P.current(S.forSite(raw, 'youtube'), 'youtube'), 'vague');
  assert.equal(P.current(S.forSite(raw, 'twitch'), 'twitch'), 'peek');
  // Netflix was never set: it has its defaults (Blackout).
  assert.equal(S.hasOwn(raw, 'netflix'), false);
  assert.equal(P.current(S.forSite(raw, 'netflix'), 'netflix'), 'blackout');
  // Switches are remembered per site too.
  raw = S.commitSite(raw, 'twitch', S.setPath(S.forSite(raw, 'twitch'), 'display.decoy', true));
  assert.equal(S.forSite(raw, 'twitch').display.decoy, true);
  assert.equal(S.forSite(raw, 'youtube').display.decoy, false);
  // Shared settings changed from one site's view reach every site.
  raw = S.commitSite(raw, 'youtube', S.setPath(S.forSite(raw, 'youtube'), 'display.colorScheme', 'viridis'));
  for (const site of ['youtube', 'twitch', 'netflix']) assert.equal(S.forSite(raw, site).display.colorScheme, 'viridis');
  assert.equal(raw.perSite.youtube.display.colorScheme, undefined, 'tuning is never copied into a site');
  // There's no default to change: with no site, the level isn't saved anywhere.
  raw = S.merge(S.DEFAULTS, S.commitSite(raw, null, P.choose(raw, 'peek')));
  assert.equal(P.current(S.forSite(raw, 'netflix'), 'netflix'), 'blackout');
  assert.equal(P.current(S.forSite(raw, 'youtube'), 'youtube'), 'vague');
  // Resetting a site puts it back on its defaults.
  raw = S.resetSite(raw, 'youtube');
  assert.equal(P.current(S.forSite(raw, 'youtube'), 'youtube'), 'blackout');
});

test('per site: v11 moves what was changed in the old Default onto the sites that used it', () => {
  const old = { version: 10, preset: 'vague', display: { thumbnails: 'vague', playerTotal: 'vague', timeLeft: 'vague', decoy: true }, perSite: { twitch: { preset: 'peek' } } };
  const raw = S.merge(S.DEFAULTS, S.migrate(old));
  for (const site of ['youtube', 'netflix', 'prime', 'hotstar']) {
    assert.equal(S.hasOwn(raw, site), true, site);
    assert.equal(S.forSite(raw, site).preset, 'vague', site);
    assert.equal(S.forSite(raw, site).display.decoy, true, site);
  }
  // A site that already had its own keeps it.
  assert.equal(S.forSite(raw, 'twitch').preset, 'peek');
  assert.equal(S.forSite(raw, 'twitch').display.decoy, false);
  // The top level is the defaults again.
  assert.equal(raw.preset, S.DEFAULTS.preset);
  assert.equal(raw.display.decoy, S.DEFAULTS.display.decoy);
  // An untouched old default copies nothing.
  assert.deepEqual(S.merge(S.DEFAULTS, S.migrate({ version: 10, preset: 'blackout' })).perSite, {});
});

test('per site: shared-only changes do not freeze a site, Off is per site', () => {
  let raw = defaults();
  raw = S.commitSite(raw, 'youtube', S.setPath(S.forSite(raw, 'youtube'), 'rules.mode', 'auto'));
  assert.equal(raw.siteRules.youtube.mode, 'auto');
  assert.equal(S.hasOwn(raw, 'youtube'), false, 'no copy made when nothing site-specific changed');
  // Off on one site switches only that site off; picking a level turns it back on.
  raw = S.commitSite(raw, 'twitch', P.choose(S.forSite(raw, 'twitch'), 'off', 'twitch'));
  assert.equal(raw.sites.twitch, false);
  assert.equal(raw.enabled, true);
  assert.equal(P.current(S.forSite(raw, 'twitch'), 'twitch'), 'off');
  assert.equal(P.current(S.forSite(raw, 'youtube'), 'youtube'), 'blackout');
  raw = S.commitSite(raw, 'twitch', P.choose(S.forSite(raw, 'twitch'), 'vague', 'twitch'));
  assert.equal(raw.sites.twitch, true);
  assert.equal(P.current(S.forSite(raw, 'twitch'), 'twitch'), 'vague');
  // Off with no site is the master switch, which wins everywhere.
  const allOff = P.choose(raw, 'off');
  assert.equal(allOff.enabled, false);
  assert.equal(P.current(S.forSite(allOff, 'twitch'), 'twitch'), 'off');
});

test('per site: stored copies are cleaned like everything else, and stay small', () => {
  const stored = {
    version: S.SCHEMA_VERSION,
    perSite: {
      youtube: { preset: 'vague', display: { thumbnails: 'vague', decoy: 'yes' }, player: { fuzzMin: 'x', skipSteps: [-5, 5] } },
      myspace: { preset: 'peek' },
      twitch: 'nonsense',
    },
  };
  const s = S.merge(S.DEFAULTS, stored);
  assert.deepEqual(Object.keys(s.perSite), ['youtube']);
  const yt = s.perSite.youtube;
  assert.equal(yt.display.thumbnails, 'vague');
  assert.equal(yt.display.decoy, false, 'wrong type falls back to the default');
  assert.equal(yt.player.fuzzMin, S.DEFAULTS.player.fuzzMin);
  assert.equal(yt.player.skipSteps, undefined, 'skip steps are fixed, not a setting');
  assert.equal(yt.display.colorScheme, undefined, 'only site fields are kept');
  // Every preset field is remembered per site.
  for (const path of P.PRESET_FIELDS) assert.ok(S.SITE_FIELDS.includes(path), path);
  // All four sites with their own copy still fit well inside sync storage's 8 KB per item.
  let all = defaults();
  for (const site of Object.keys(S.SITES)) all = S.commitSite(all, site, P.choose(S.forSite(all, site), 'peek', site));
  // …with every site in auto mode and a few channels and keywords of its own.
  for (const site of Object.keys(S.SITES)) {
    let v = S.forSite(all, site);
    v = S.setPath(v, 'rules.mode', 'auto');
    v = S.setPath(v, 'rules.neverChannels', [{ id: 'UC' + 'x'.repeat(22), name: 'Some Channel', handle: '@somechannel' }]);
    v = S.setPath(v, 'rules.protectKeywords', [...v.rules.protectKeywords, 'my own word']);
    all = S.commitSite(all, site, v);
  }
  const bytes = new TextEncoder().encode(JSON.stringify({ [S.STORAGE_KEY]: S.toStored(S.merge(S.DEFAULTS, all)) })).length;
  assert.ok(bytes < 7000, `${bytes} bytes`);
});

test('migration v7 and v12: untouched old time-left words become the current four, edited ones stay', () => {
  const NOW = ['Nearly there', 'Some time left', 'Under an hour', 'Over an hour'];
  const old = [{ max: 300, label: 'Not long now' }, { max: 1200, label: 'A while yet' }, { max: null, label: 'Plenty left' }];
  const upgraded = S.merge(S.DEFAULTS, S.migrate({ version: 6, display: { timeLeftLabels: old } }));
  assert.deepEqual(upgraded.display.timeLeftLabels.map((b) => b.label), NOW);
  const v7 = [[300, 'A few minutes left'], [1200, 'A while left'], [3600, 'Plenty left'], [null, 'Over an hour left']].map(([max, label]) => ({ max, label }));
  assert.deepEqual(S.merge(S.DEFAULTS, S.migrate({ version: 11, display: { timeLeftLabels: v7 } })).display.timeLeftLabels.map((b) => b.label), NOW);
  const tweaked = v7.map((b, i) => (i === 0 ? { ...b, label: 'Almost done' } : b));
  assert.deepEqual(S.merge(S.DEFAULTS, S.migrate({ version: 11, display: { timeLeftLabels: tweaked } })).display.timeLeftLabels, tweaked);
  const mine = [{ max: 600, label: 'Soon' }, { max: null, label: 'Ages' }];
  const kept = S.merge(S.DEFAULTS, S.migrate({ version: 6, display: { timeLeftLabels: mine } }));
  assert.deepEqual(kept.display.timeLeftLabels, mine);
});

test('jump keys: the setting is gone, and a stored one is dropped', () => {
  assert.ok(!('blockJumpKeys' in S.DEFAULTS.player));
  assert.ok(!P.PRESET_FIELDS.includes('player.blockJumpKeys'));
  const old = S.merge(S.DEFAULTS, S.migrate({ version: 12, player: { blockJumpKeys: true }, perSite: { youtube: { player: { blockJumpKeys: true, showElapsed: false } } } }));
  assert.ok(!('blockJumpKeys' in old.player) && !('blockJumpKeys' in old.perSite.youtube.player));
  assert.equal(old.perSite.youtube.player.showElapsed, false);
});

test('playlist hiding: its own switch, not part of any level', () => {
  assert.ok(!P.PRESET_FIELDS.some((f) => f.startsWith('leaks.playlist')));
  const mine = S.setPath(S.setPath(S.DEFAULTS, 'leaks.playlistUpcoming', 5), 'leaks.playlistPosition', false);
  for (const id of ['peek', 'vague', 'blackout']) {
    const s = P.apply(mine, id);
    assert.deepEqual([s.leaks.playlists, s.leaks.playlistPosition, s.leaks.playlistUpcoming], [true, false, 5], id);
  }
  // Switched off, the page sees nothing hidden; the two settings are kept as they were.
  const off = S.setPath(S.DEFAULTS, 'leaks.playlists', false);
  assert.ok(P.matches(off, 'blackout'));
  assert.deepEqual([S.applyPlaylists(off).leaks.playlistPosition, S.applyPlaylists(off).leaks.playlistUpcoming], [false, -1]);
  assert.deepEqual([off.leaks.playlistPosition, off.leaks.playlistUpcoming], [true, 0]);
  assert.equal(S.applyPlaylists(S.DEFAULTS), S.DEFAULTS);
  // v15: a copy that hid nothing in playlists (Rounding did that) starts with the switch off.
  const m = S.migrate({ version: 14, perSite: { youtube: { leaks: { playlistPosition: false, playlistUpcoming: -1 } }, twitch: { leaks: { playlistPosition: true, playlistUpcoming: 3 } } } });
  assert.deepEqual(m.perSite.youtube.leaks, { playlists: false, playlistPosition: true, playlistUpcoming: 0 });
  assert.deepEqual(m.perSite.twitch.leaks, { playlistPosition: true, playlistUpcoming: 3 });
});
