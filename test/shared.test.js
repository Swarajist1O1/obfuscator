const test = require('node:test');
const assert = require('node:assert/strict');

const T = require('../src/shared/timestamps.js');
const S = require('../src/shared/settings.js');
const R = require('../src/shared/rules.js');
const M = require('../src/shared/fakebar-math.js');
const P = require('../src/shared/presets.js');
const Sites = require('../src/shared/sites.js');

// The settings as one site sees them (YouTube unless given), with dotted paths patched.
const settings = (patch = {}, site = 'youtube') => {
  let s = S.forSite(S.merge(S.DEFAULTS, {}), site);
  for (const [path, value] of Object.entries(patch)) s = S.setPath(s, path, value);
  return s;
};

test('timestamps: clock detection', () => {
  for (const t of ['0:59', '12:34', '1:02:03', ' 3:45 ', '10:00:00']) assert.ok(T.isClock(t), t);
  for (const t of ['12', '1:2', '12:345', '1:60', '1:60:00', 'abc', '12:34 PM', '']) assert.ok(!T.isClock(t), t);
  assert.equal(T.parseClock('1:02:03'), 3723);
  assert.ok(Number.isNaN(T.parseClock('nope')));
});

test('timestamps: runtime phrases', () => {
  for (const t of ['1h 47m', '52m', '45 min', '2 hours', '1 hr 3 min', '3h', '1 hour, 5 minutes', '90 mins'])
    assert.ok(T.isRuntimePhrase(t), t);
  for (const t of ['5 minutes ago', 'Season 2', '1080p', 'h', '12', '2 days', 'max 3m views'])
    assert.ok(!T.isRuntimePhrase(t), t);
});

test('timestamps: progress against a length ("34 of 49m") and lengths in seconds', () => {
  for (const t of ['34 of 49m', '1h 2m of 1h 58m', '12:30 of 45:00', '5m of 52 min'])
    assert.ok(T.isWatchedOf(t) && T.isDurationText(t), t);
  for (const t of ['1 of 8', 'Episode 3 of 10', '34 of 49', 'out of 5m', 'Season 1 of 3'])
    assert.ok(!T.isWatchedOf(t), t);
  assert.equal(T.parseDuration('1:02:03'), 3723);
  assert.equal(T.parseDuration('1h 3m'), 3780);
  assert.equal(T.parseDuration('52 min'), 3120);
  assert.equal(T.parseDuration('2m 15s'), 135);
  assert.equal(T.parseDuration('2 hours'), 7200);
  assert.ok(Number.isNaN(T.parseDuration('34 of 49m')));
  assert.ok(Number.isNaN(T.parseDuration('Season 2')));
});

test('timestamps: find and mask in free text', () => {
  const s = 'Goal at 1:23:45, replay 2:10 — not 10:30:15:00 or 1:99';
  const found = T.findClocks(s).map((h) => h.text);
  assert.deepEqual(found, ['1:23:45', '2:10']);
  assert.equal(T.maskClocks('at 12:34!').text, 'at ••:••!');
  assert.equal(T.formatClock(3723), '1:02:03');
  assert.equal(T.formatClock(65), '1:05');
});

test('settings: merge keeps defaults and drops junk', () => {
  const s = S.merge(S.DEFAULTS, { siteRules: { youtube: { mode: 'always', unsure: 'maybe' }, nowhere: {} }, perSite: { youtube: { player: { progressBar: 'native', fuzzMin: 'x' } } }, bogus: 1 });
  assert.equal(s.siteRules.youtube.mode, 'always');
  assert.equal(s.siteRules.youtube.unsure, 'protect'); // not a choice: back to the default
  assert.deepEqual(Object.keys(s.siteRules), Sites.IDS); // every site, nothing else
  assert.equal(s.perSite.youtube.player.progressBar, 'native');
  assert.equal(s.perSite.youtube.player.fuzzMin, S.DEFAULTS.player.fuzzMin); // wrong type falls back
  // The top-level site fields are only the defaults: nothing stored there sticks.
  assert.equal(S.merge(S.DEFAULTS, { player: { progressBar: 'native' }, preset: 'peek' }).player.progressBar, S.DEFAULTS.player.progressBar);
  assert.equal(S.merge(S.DEFAULTS, { preset: 'peek' }).preset, S.DEFAULTS.preset);
  assert.equal(s.bogus, undefined);
  assert.equal(s.leaks.chapters, true);
  assert.notEqual(s.siteRules.youtube.protectKeywords, Sites.SITES.youtube.rules.protectKeywords); // copied, not shared
});

test('rules: precedence', () => {
  const auto = settings();
  assert.equal(auto.rules.mode, 'auto'); // video type hiding on from the start
  const meta = { site: 'youtube', title: 'Some video', channel: 'Chan', channelId: 'UC1' };

  assert.equal(R.decide(meta, settings({ enabled: false })).rule, 'disabled');
  assert.equal(R.decide(meta, settings({ 'sites.youtube': false })).rule, 'site');
  assert.equal(R.decide({ ...meta, videoId: 'a' }, settings(), { revealedVideoId: 'a' }).rule, 'revealed');

  // In "always" mode only the never list can turn protection off.
  const everything = settings({ 'rules.mode': 'always' });
  assert.equal(R.decide({ ...meta, title: 'How to bake bread' }, everything).rule, 'mode');
  const never = settings({ 'rules.mode': 'always', 'rules.neverChannels': [{ id: 'UC1', name: 'whatever' }] });
  assert.equal(R.decide(meta, never).rule, 'channel-never');
  // A channel's rule comes before the stories rules too.
  assert.equal(R.decide({ ...meta, title: 'Arsenal vs Chelsea' }, settings({ 'rules.neverChannels': [{ id: 'UC1', name: 'whatever' }] })).rule, 'channel-never');

  const always = S.setPath(auto, 'rules.alwaysChannels', [{ name: '@Chan' }]);
  assert.equal(R.decide({ ...meta, title: 'How to bake bread' }, always).rule, 'channel-always');
  assert.equal(R.decide({ ...meta, title: 'How to bake bread' }, always).level, null);

  // Custom rules: the channel's own level comes with the decision; unknown levels are ignored.
  const own = S.setPath(auto, 'rules.alwaysChannels', [{ name: '@Chan', level: 'vague' }]);
  const d = R.decide({ ...meta, title: 'How to bake bread' }, own);
  assert.deepEqual([d.protect, d.rule, d.level], [true, 'channel-always', 'vague']);
  const odd = S.setPath(auto, 'rules.alwaysChannels', [{ name: '@Chan', level: 'loud' }]);
  assert.equal(R.decide(meta, odd).level, null);

  // A site set to Off still hides channels with custom rules (at Blackout if they have no
  // level of their own); the master switch turns those off too.
  const offOwn = S.setPath(own, 'sites.youtube', false);
  assert.deepEqual([R.decide(meta, offOwn).protect, R.decide(meta, offOwn).level], [true, 'vague']);
  assert.equal(R.decide({ ...meta, channel: 'Other', channelId: 'UC2' }, offOwn).rule, 'site');
  assert.equal(R.decide(meta, S.setPath(always, 'sites.youtube', false)).level, 'blackout');
  assert.equal(R.decide(meta, S.setPath(offOwn, 'enabled', false)).rule, 'disabled');
  assert.equal(R.decide({ ...meta, videoId: 'a' }, offOwn, { revealedVideoId: 'a' }).rule, 'revealed');

  assert.equal(R.decide({ ...meta, title: 'Final Fantasy review' }, auto).rule, 'keyword-ignore');
  assert.equal(R.decide({ ...meta, title: 'Arsenal vs Chelsea | Highlights' }, auto).rule, 'keyword-protect');
  assert.equal(R.decide({ ...meta, title: 'Painting a canvas', category: 'Sports' }, auto).rule, 'category-protect');
  assert.equal(R.decide({ ...meta, title: 'Painting a canvas', category: 'Music' }, auto).rule, 'category-ignore');
  // Films and series: video type hiding starts off, so every title is hidden, trailers too.
  // Turned on, trailers and extras show and everything else is hidden.
  const nf = { site: 'netflix', title: 'Some Show: Season 2 Official Trailer' };
  assert.equal(R.decide(nf, settings({}, 'netflix')).rule, 'mode');
  assert.equal(R.decide(nf, settings({ 'rules.mode': 'auto' }, 'netflix')).rule, 'keyword-ignore');
  assert.equal(R.decide({ site: 'netflix', title: 'Some Show' }, settings({ 'rules.mode': 'auto' }, 'netflix')).rule, 'unsure');
  assert.equal(R.decide({ site: 'netflix', title: 'Some Show' }, settings({ 'rules.mode': 'auto' }, 'netflix')).protect, true);
  // No site, no rules: hide.
  assert.equal(R.decide({ title: 'x' }, S.forSite(S.merge(S.DEFAULTS, {}), null)).protect, true);

  const unsureReveal = S.setPath(auto, 'rules.unsure', 'reveal');
  assert.equal(R.decide({ ...meta, title: 'Painting a canvas' }, unsureReveal).protect, false);
  assert.equal(R.decide({ ...meta, title: 'Painting a canvas' }, auto).protect, true);
});

test('rules: keywords are whole-word and case-insensitive', () => {
  assert.equal(R.findKeyword(['vs'], 'Canvas tips'), null);
  assert.equal(R.findKeyword(['vs'], 'A VS B'), 'vs');
  assert.equal(R.findKeyword(['how to'], 'HOW  TO cook'), 'how to');
  assert.equal(R.findKeyword(["let's play"], "Let's Play Zelda"), "let's play");
  // Curly apostrophes, hyphens and missing spaces.
  assert.equal(R.findKeyword(["let's play"], 'Let’s Play Zelda'), "let's play");
  for (const t of ['The Semi-Final', 'semifinal recap', 'SEMI  FINAL']) assert.equal(R.findKeyword(['semi final'], t), 'semi final', t);
  assert.equal(R.findKeyword(['how to'], 'How-to: knots'), 'how to');
  assert.equal(R.findKeyword(['any%', '#shorts'], 'Zelda Any% WR'), 'any%');
  assert.equal(R.findKeyword(['#shorts'], 'cat #shorts'), '#shorts');
  assert.equal(R.findKeyword(['ost'], 'Most replayed'), null);
});

test('sites: two templates, and each site gets what it has', () => {
  assert.deepEqual(Sites.IDS.map((id) => Sites.SITES[id].template), ['channels', 'channels', 'streaming', 'streaming', 'streaming']);
  assert.equal(S.SITES.twitch, 'Twitch VODs');
  // Every site draws our bar now: Netflix seeks through its player API, Prime Video through
  // video.currentTime. Prime shows an elapsed time (kept or hidden); Netflix doesn't.
  assert.ok(Sites.has('twitch', 'bar', 'fuzzy') && Sites.has('youtube', 'channels'));
  assert.ok(Sites.has('prime', 'bar', 'fuzzy') && Sites.has('prime', 'bar', 'native') && !Sites.has('prime', 'channels') && Sites.has('prime', 'styles'));
  assert.ok(Sites.has('prime', 'player', 'showElapsed') && Sites.has('prime', 'leaks', 'playlistUpcoming') && Sites.has('prime', 'player', 'forwardSeek'));
  assert.ok(Sites.has('netflix', 'bar', 'fuzzy') && Sites.has('netflix', 'bar', 'decoy') && Sites.has('netflix', 'styles') && !Sites.has('netflix', 'channels'));
  assert.ok(Sites.has('netflix', 'player', 'skipSteps') && !Sites.has('netflix', 'player', 'showElapsed'));
  // JioHotstar: like Netflix (no elapsed time), sought through video.currentTime like Prime.
  assert.ok(Sites.has('hotstar', 'bar', 'fuzzy') && Sites.has('hotstar', 'bar', 'native') && Sites.has('hotstar', 'styles') && !Sites.has('hotstar', 'channels'));
  assert.ok(Sites.has('hotstar', 'player', 'skipSteps') && !Sites.has('hotstar', 'player', 'showElapsed') && Sites.has('hotstar', 'leaks', 'playlistPosition'));
  assert.ok(Sites.has('youtube', 'leaks', 'chapters') && Sites.has('twitch', 'leaks', 'chapters'));
  // Twitch has chapters and a watched bar, but no comments, heatmap or playlists.
  assert.ok(Sites.has('twitch', 'leaks', 'thumbnailProgress') && !Sites.has('twitch', 'leaks', 'heatmap') && !Sites.has('twitch', 'leaks', 'playlistPosition'));
  assert.equal(Sites.SITES.youtube.features.categories, 'fixed');
  assert.equal(Sites.SITES.twitch.features.categories, 'free');
  assert.ok(Sites.has('twitch', 'categories', 'free') && !Sites.has('twitch', 'categories', 'fixed') && !Sites.has('prime', 'categories'));
  // Site rules add to the template's lists.
  const yt = Sites.SITES.youtube.rules;
  const base = Sites.TEMPLATES.channels.rules;
  assert.ok(base.protectKeywords.every((k) => yt.protectKeywords.includes(k)));
  assert.ok(yt.ignoreKeywords.includes('#shorts') && !Sites.SITES.twitch.rules.ignoreKeywords.includes('#shorts'));
  assert.ok(Sites.SITES.twitch.rules.ignoreCategories.includes('Just Chatting'));
  // On Twitch "game" and "vod" fit nearly everything, so the game decides instead.
  assert.ok(['game', 'gameplay', 'vod'].every((k) => !Sites.SITES.twitch.rules.protectKeywords.includes(k) && Sites.SITES.youtube.rules.protectKeywords.includes(k)));
  assert.ok(Sites.SITES.twitch.rules.protectKeywords.includes('speedrun'));
  assert.ok(Sites.SITES.youtube.rules.protectCategories.every((c) => Sites.YT_CATEGORIES.includes(c)));
  for (const id of Sites.IDS) {
    const r = Sites.defaultRules(id);
    assert.deepEqual(Object.keys(r).sort(), Object.keys(base).sort(), id);
    // Video type hiding: on where there are channels, off on films and series.
    assert.equal(r.mode, Sites.has(id, 'channels') ? 'auto' : 'always', id);
    // No keyword is on both lists, and no list repeats itself.
    assert.ok(!r.protectKeywords.some((k) => r.ignoreKeywords.includes(k)), id);
    for (const k of ['protectKeywords', 'ignoreKeywords']) assert.equal(new Set(r[k]).size, r[k].length, id + k);
  }
  assert.notEqual(Sites.defaultRules('youtube'), Sites.defaultRules('youtube')); // fresh copies
  // Each site has its own accent, light and dark, as [accent, text on it] hex colours.
  const hex = /^#[0-9a-f]{6}$/;
  const accents = Sites.IDS.map((id) => Sites.SITES[id].theme);
  assert.ok(accents.every((t) => t && ['light', 'dark'].every((m) => t[m].length === 2 && t[m].every((c) => hex.test(c)))));
  assert.equal(new Set(accents.map((t) => t.light[0])).size, Sites.IDS.length);
});

test('rules: each site has its own, and storage keeps only what changed', () => {
  let raw = S.merge(S.DEFAULTS, {});
  const yt = S.forSite(raw, 'youtube');
  assert.deepEqual(yt.rules, Sites.defaultRules('youtube'));
  raw = S.commitSite(raw, 'youtube', S.setPath(S.setPath(yt, 'rules.mode', 'always'), 'rules.neverChannels', [{ name: 'Chan' }]));
  raw = S.merge(S.DEFAULTS, raw);
  assert.equal(raw.rules, undefined);
  assert.equal(raw.siteRules.youtube.mode, 'always');
  assert.equal(raw.siteRules.twitch.mode, 'auto');
  assert.equal(S.hasOwn(raw, 'youtube'), false, 'rules alone make no copy of the level');
  assert.equal(S.forSite(raw, null).rules, null);
  // Only the changes are stored; the rest comes back from the site's defaults.
  const stored = S.compactSiteRules(raw.siteRules);
  assert.deepEqual(stored, { youtube: { mode: 'always', neverChannels: [{ name: 'Chan' }] } });
  assert.deepEqual(S.merge(S.DEFAULTS, { ...raw, siteRules: stored }).siteRules, raw.siteRules);
  // Twitch games match however they're capitalised.
  const tw = settings({ 'rules.mode': 'auto' }, 'twitch');
  assert.equal(R.decide({ site: 'twitch', title: 'chill stream', category: 'just chatting' }, tw).rule, 'category-ignore');
  assert.equal(R.decide({ site: 'twitch', title: 'chill stream', category: 'Elden Ring' }, tw).rule, 'unsure');
});

test('settings: v10 turns the shared rules into rules per site', () => {
  const v9 = {
    version: 9,
    mode: 'auto',
    rules: {
      alwaysChannels: [{ id: 'UCa', name: 'Yt' }, { name: 'streamer' }],
      neverChannels: [{ name: '@handle' }],
      protectKeywords: ['mine'],
      ignoreKeywords: [
        'tutorial', 'how to', 'how-to', 'guide', 'review', 'unboxing', 'explained',
        'podcast', 'interview', 'news', 'lecture', 'course', 'lesson', 'tips', 'setup',
        'install', 'recipe', 'asmr', 'lofi', 'music video', 'official audio', 'lyrics',
        'trailer', 'teaser',
      ],
      protectCategories: ['Sports'],
      ignoreCategories: ['Music', 'Howto & Style', 'Education', 'Science & Technology', 'News & Politics', 'Autos & Vehicles'],
      unsure: 'reveal',
    },
  };
  const s = S.merge(S.DEFAULTS, S.migrate(v9));
  assert.equal(s.mode, undefined);
  assert.equal(s.rules, undefined);
  const { youtube: yt, twitch: tw, netflix: nf } = s.siteRules;
  assert.deepEqual([yt.mode, tw.mode, nf.mode], ['auto', 'auto', 'always']);
  assert.deepEqual([yt.unsure, tw.unsure, nf.unsure], ['reveal', 'reveal', 'protect']);
  // Edited lists are kept; untouched ones get the new suggestions.
  assert.deepEqual([yt.protectKeywords, tw.protectKeywords], [['mine'], ['mine']]);
  assert.deepEqual(yt.ignoreKeywords, Sites.SITES.youtube.rules.ignoreKeywords);
  // v14: Film, Gaming, Entertainment and Comedy were moved off "hide" there, to no rule, and
  // stay without one; Sports stays at Blackout; the rest take their new suggested levels.
  assert.deepEqual(yt.protectCategories, ['Sports']);
  assert.deepEqual(tw.protectCategories, Sites.SITES.twitch.rules.protectCategories);
  assert.deepEqual(yt.ignoreCategories, Sites.SITES.youtube.rules.ignoreCategories);
  assert.deepEqual([yt.peekCategories, yt.vagueCategories], [Sites.SITES.youtube.rules.peekCategories, []]);
  // YouTube channels stay on YouTube; a bare name could be either.
  assert.deepEqual(yt.alwaysChannels.map((e) => e.name), ['Yt', 'streamer']);
  assert.deepEqual(tw.alwaysChannels.map((e) => e.name), ['streamer']);
  assert.deepEqual([yt.neverChannels.length, tw.neverChannels.length], [1, 0]);
  assert.deepEqual(nf.alwaysChannels, []);
  // Untouched v9 settings: nothing to keep.
  assert.deepEqual(S.compactSiteRules(S.merge(S.DEFAULTS, S.migrate({ version: 9, mode: 'always', rules: {} })).siteRules), {});
});

test('fakebar: fuzzy ceiling is stable per video and always longer than the video', () => {
  const cfg = settings().player;
  const a = M.computeCeiling(600, cfg, 'vidA');
  assert.equal(a, M.computeCeiling(600, cfg, 'vidA'));
  assert.notEqual(a, M.computeCeiling(600, cfg, 'vidB'));
  for (let i = 0; i < 500; i++) {
    const c = M.computeCeiling(600, cfg, 'v' + i);
    assert.ok(c >= 600 * cfg.fuzzMin - 1e-9 && c <= 600 * cfg.fuzzMax + 1e-9, String(c));
  }
  assert.equal(M.computeCeiling(Infinity, cfg, 'live'), null);
  assert.equal(M.computeCeiling(NaN, cfg, 'x'), null);
});

test('fakebar: v8 turns the removed "fixed" bar into Padded, per site too', () => {
  const s = S.merge(S.DEFAULTS, S.migrate({ version: 7, player: { progressBar: 'fixed', showBar: true }, perSite: { youtube: { player: { progressBar: 'fixed', showBar: true } }, twitch: { player: { progressBar: 'native', showBar: true } }, prime: { player: { progressBar: 'decoy', showBar: true } } } }));
  // A showing Padded bar is Off with the player's button on since v9: still a Padded bar.
  // (The old default's bar is on the sites that used it since v11.)
  const nfPlayer = S.forSite(s, 'netflix').player;
  assert.deepEqual([nfPlayer.progressBar, nfPlayer.showBar, S.barMode(nfPlayer)], ['off', true, 'fuzzy']);
  assert.equal(S.barMode(s.perSite.youtube.player), 'fuzzy');
  assert.equal(s.perSite.prime.player.progressBar, 'decoy');
  assert.equal(s.perSite.twitch.player.progressBar, 'native');
  assert.equal(S.barMode({ showBar: true, progressBar: 'fixed' }), 'fuzzy');
  assert.equal('fixedCeilingMinutes' in s.player, false);
});

test('fakebar: fraction never hits the end and seeking respects watched limit', () => {
  assert.equal(M.toFraction(10000, 100), 0.999);
  assert.equal(M.toFraction(50, 200), 0.25);

  const base = { ceiling: 200, duration: 100, maxWatched: 40 };
  assert.deepEqual(M.fromFraction(0.1, { ...base, forwardSeek: 'watched' }), { time: 20, limited: false });
  assert.deepEqual(M.fromFraction(0.9, { ...base, forwardSeek: 'watched' }), { time: 40, limited: true });
  assert.deepEqual(M.fromFraction(0.3, { ...base, forwardSeek: 'free' }), { time: 60, limited: false });
  assert.deepEqual(M.fromFraction(0.9, { ...base, forwardSeek: 'free' }), { time: 99.5, limited: true });
});

test('timestamps: playlist counts and positions', () => {
  for (const t of ['86 videos', '1 video', '1,204 videos', '12 episodes', ' 7 parts ']) assert.ok(T.isVideoCount(t), t);
  for (const t of ['86', 'videos', '86 views', 'Part 86 FINALE', '86 videos ago']) assert.ok(!T.isVideoCount(t), t);
  assert.equal(T.maskSeriesCount('5 Seasons'), '? Seasons');
  assert.equal(T.maskSeriesCount(' 1 Season '), '? Seasons');
  assert.equal(T.maskSeriesCount('8 Episodes'), '? Episodes');
  assert.equal(T.maskSeriesCount('2 Parts'), '? Parts');
  assert.equal(T.maskSeriesCount('3 volumes'), '? volumes');
  assert.equal(T.maskSeriesCount('2 seasons'), '? seasons'); // Prime Video's case
  assert.equal(T.maskSeriesCount('5 episodes'), '? episodes');
  assert.equal(T.maskSeriesCount('Season 1 (8 Episodes)'), 'Season 1');
  assert.equal(T.maskSeriesCount('(1 Episode)'), '');
  assert.equal(T.maskSeriesCount('Episodes 49-72'), 'Episodes 49–?'); // Prime Video's ranges
  // JioHotstar's label lists it with the year and rating.
  assert.equal(T.maskSeriesCount('Release Year: 2025, Age Rating: U/A 16+, 3 Seasons, Language:  7 Languages'), 'Release Year: 2025, Age Rating: U/A 16+, ? Seasons, Language:  7 Languages');
  assert.equal(T.maskSeriesCount('Watch Latest Season, S4 E1'), null);
  assert.equal(T.maskSeriesCount('I watched 3 seasons of it'), null);
  assert.equal(T.maskSeriesCount('Episodes 1 – 24'), 'Episodes 1–?');
  assert.equal(T.maskSeriesCount('Episode range selector, Episode 1-24 are selected'), 'Episode range selector, Episode 1–? are selected');
  assert.ok(T.isEpisodeRange('Episodes 73-80') && !T.isEpisodeRange('Episode range selector, Episode 1-24 are selected') && !T.isEpisodeRange('Season 2'));
  for (const t of ['Limited Series', 'Season 5', 'Stranger Things 5', '49m', 'Episodes', '1. Chapter One', 'Season 5 Trailer']) {
    assert.equal(T.maskSeriesCount(t), null, t);
  }
  assert.equal(T.parsePosition('1 / 86'), 1);
  assert.equal(T.parsePosition('12/86'), 12);
  assert.equal(T.parsePosition('1 / ?'), null);
  assert.equal(T.parsePosition('HeroVoltsy - 1 / 86'), null);
});

test('settings: v1 → v2 migration turns playlist hiding on once', () => {
  // v1 stored the old default (false) for every user who saved anything.
  const v1 = { mode: 'auto', leaks: { playlistPosition: false, chapters: false } };
  const s = S.merge(S.DEFAULTS, S.migrate(v1));
  const yt = S.forSite(s, 'youtube');
  assert.equal(yt.leaks.playlistPosition, true);
  assert.equal(yt.leaks.chapters, false); // other choices kept
  assert.equal(s.siteRules.youtube.mode, 'auto');
  assert.equal(s.version, S.SCHEMA_VERSION);
  // Once on v2, the user's own "off" sticks.
  const off = S.commitSite(s, 'youtube', S.setPath(yt, 'leaks.playlistPosition', false));
  const v2 = S.merge(S.DEFAULTS, S.migrate(off));
  assert.equal(S.forSite(v2, 'youtube').leaks.playlistPosition, false);
  assert.equal(S.migrate(undefined), undefined);
});

test('settings: bar is Padded by default; Off has the player\'s button, a style has none', () => {
  const all = S.merge(S.DEFAULTS, {});
  for (const site of S.SITE_IDS || Object.keys(S.SITES)) assert.equal(S.forSite(all, site).player.progressBar, 'fuzzy', site);
  const d = S.setPath(all, 'player.progressBar', 'off');
  assert.deepEqual([d.player.progressBar, d.player.showBar], ['off', false]);
  assert.equal(S.barMode(d.player), 'hidden');
  assert.equal(S.barToggle(d.player), true);
  assert.equal(S.barMode({ ...d.player, showBar: true }), 'fuzzy'); // shown from the player's button
  for (const style of ['fuzzy', 'decoy', 'native']) {
    // A style is always shown, whatever the button last did, and there's no button.
    assert.equal(S.barMode({ progressBar: style, showBar: false }), style);
    assert.equal(S.barToggle({ progressBar: style }), false);
  }
  assert.equal(S.barMode({ showBar: true, progressBar: 'hidden' }), 'fuzzy'); // stale value

  const v2hidden = S.merge(S.DEFAULTS, S.migrate({ version: 2, player: { progressBar: 'hidden' } }));
  // Old settings went into each site's own copy, so the new Padded default doesn't touch them.
  const yt = (x) => S.forSite(x, 'youtube').player;
  assert.deepEqual([yt(v2hidden).progressBar, yt(v2hidden).showBar], ['off', false]);
  const v8off = S.merge(S.DEFAULTS, S.migrate({ version: 8, player: { progressBar: 'decoy', showBar: false } }));
  assert.equal(S.barMode(yt(v8off)), 'hidden'); // a bar that was off stays off
});

test('presets: levels leave the progress bar alone', () => {
  for (const style of ['off', 'fuzzy', 'decoy', 'native']) {
    const s = S.setPath(S.merge(S.DEFAULTS, {}), 'player.progressBar', style);
    for (const p of P.PRESETS) {
      const out = P.apply(s, p.id);
      assert.equal(out.player.progressBar, style, `${p.id} kept ${style}`);
      assert.equal(P.current(out), p.id); // and the level isn't "Custom" because of it
    }
  }
  assert.equal(P.PRESET_FIELDS.some((f) => f.startsWith('player.showBar') || f === 'player.progressBar'), false);
});

test('timestamps: which way a playlist runs', () => {
  assert.equal(T.episodeNumber("A Fiery Rite of Passage! - Let's Play Pokémon: Legends Z-A - Part 12 (Nintendo Switch 2)"), 12);
  assert.equal(T.episodeNumber('Pokemon Adventures Red Chapter Part 1 - BETA 13 Rom hack'), 1);
  assert.equal(T.episodeNumber('Show S02E07 recap'), 7);
  assert.equal(T.episodeNumber('Ep. 5: the heist'), 5);
  assert.equal(T.episodeNumber('#13 The Leader of Team MZ'), 13);
  assert.equal(T.episodeNumber('How to fix a bike'), null);
  assert.equal(T.ageSeconds('18K 3mo ago'), 3 * 2592000);
  assert.equal(T.ageSeconds('529K views • 8 years ago'), 8 * 31536000);
  assert.equal(T.ageSeconds('5 minutes ago'), 300);
  assert.equal(T.ageSeconds('529K'), null);

  const titled = (ns) => ns.map((n) => ({ title: `Let's Play - Part ${n}`, text: '' }));
  assert.equal(T.isNewestFirst(titled([13, 12, 11, 10, 9])), true);
  assert.equal(T.isNewestFirst(titled([1, 2, 3, 4, 5])), false);
  assert.equal(T.isNewestFirst(titled([1, 2, 3, 7, 4, 5])), false, 'one out of place is still in order');
  assert.equal(T.isNewestFirst(titled([3])), false, 'too little to tell');
  // No part numbers: newest uploads first means ages grow down the list.
  const aged = (ts) => ts.map((t) => ({ title: 'Untitled vlog', text: t }));
  assert.equal(T.isNewestFirst(aged(['2 days ago', '1 week ago', '3 weeks ago', '2 months ago'])), true);
  assert.equal(T.isNewestFirst(aged(['2 years ago', '1 year ago', '6 months ago', '1 month ago'])), false);
  assert.equal(T.isNewestFirst(aged(['3 months ago', '3 months ago', '3 months ago'])), false);
});

test('rules: video type rules hide at a level of their own; the category comes before the title', () => {
  const auto = settings({ 'rules.mode': 'auto' });
  const meta = { site: 'youtube', channel: 'Someone', channelId: 'UC9' };
  const pick = (d) => [d.rule, d.protect, d.level || null];
  // Categories: one level each, checked before the title words.
  assert.deepEqual(pick(R.decide({ ...meta, title: 'Arsenal vs Chelsea', category: 'Sports' }, auto)), ['category-protect', true, 'blackout']);
  assert.deepEqual(pick(R.decide({ ...meta, title: 'Speedrun tutorial', category: 'Gaming' }, auto)), ['category-protect', true, 'vague']);
  assert.deepEqual(pick(R.decide({ ...meta, title: 'Day 3 in Rome', category: 'Travel & Events' }, auto)), ['category-protect', true, 'peek']);
  assert.deepEqual(pick(R.decide({ ...meta, title: 'Arsenal vs Chelsea', category: 'Education' }, auto)), ['category-ignore', false, null]);
  assert.equal(R.decide({ ...meta, title: 'x', category: 'Gaming' }, auto).reason, 'Category: Gaming: Vague');
  // Every YouTube category has a level to start with.
  const r = auto.rules;
  for (const c of S.YT_CATEGORIES) assert.equal(R.CATEGORY_LISTS.filter(([list]) => r[list].includes(c)).length, 1, c);
  // No category (a thumbnail): the title's Off list, then its Blackout list.
  assert.deepEqual(pick(R.decide({ ...meta, title: 'Final Fantasy review' }, auto)), ['keyword-ignore', false, null]);
  assert.deepEqual(pick(R.decide({ ...meta, title: 'Arsenal vs Chelsea | Highlights' }, auto)), ['keyword-protect', true, 'blackout']);
  // When nothing matches: the site's level (no level of its own), Off or a level.
  const none = { ...meta, title: 'Painting a canvas' };
  assert.deepEqual(pick(R.decide(none, auto)), ['unsure', true, null]);
  assert.deepEqual(pick(R.decide(none, S.setPath(auto, 'rules.unsure', 'reveal'))), ['unsure', false, null]);
  assert.deepEqual(pick(R.decide(none, S.setPath(auto, 'rules.unsure', 'vague'))), ['unsure', true, 'vague']);
  assert.equal(S.merge(S.DEFAULTS, { siteRules: { youtube: { unsure: 'peek' } } }).siteRules.youtube.unsure, 'peek');
  // A channel's own level is named as the level picker names it.
  const own = S.setPath(auto, 'rules.alwaysChannels', [{ name: 'Someone', level: 'peek' }]);
  assert.equal(R.decide(none, own).reason, "This channel's own level: Rounding");
});

test('migration v14: an untouched category table takes the new levels; changes are kept', () => {
  const yt = (rules) => S.merge(S.DEFAULTS, S.migrate({ version: 13, siteRules: { youtube: rules } })).siteRules.youtube;
  const def = Sites.SITES.youtube.rules;
  const OLD_HIDE = ['Film & Animation', 'Sports', 'Gaming', 'Entertainment', 'Comedy'];
  const OLD_SHOW = ['Music', 'Howto & Style', 'Education', 'Science & Technology', 'News & Politics', 'Autos & Vehicles'];
  const same = yt({ protectCategories: OLD_HIDE, ignoreCategories: OLD_SHOW });
  for (const k of ['ignoreCategories', 'peekCategories', 'vagueCategories', 'protectCategories']) assert.deepEqual(same[k], def[k], k);
  // Gaming moved to "show", Music to "hide": they keep that, as Off and Blackout.
  const moved = yt({ protectCategories: [...OLD_HIDE.filter((c) => c !== 'Gaming'), 'Music'], ignoreCategories: [...OLD_SHOW.filter((c) => c !== 'Music'), 'Gaming'] });
  assert.ok(moved.ignoreCategories.includes('Gaming') && !moved.vagueCategories.includes('Gaming'));
  assert.ok(moved.protectCategories.includes('Music') && !moved.ignoreCategories.includes('Music'));
  assert.deepEqual(moved.peekCategories, def.peekCategories);
});
