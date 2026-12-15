/*
 * Live check against real primevideo.com (needs network), signed out:
 *
 *   1. A season's page: episode runtimes, "2 seasons", the season picker and the episode list.
 *   2. A film's page: its runtime badge.
 *   2b. A long season Prime splits into episode ranges ("Episodes 1-24"…): the range picker and
 *       the season picker, each ending with our "hidden by Obfuscator" note.
 *   3. The player, on a title Prime lets anyone watch free (with ads): our clock, bar and skip
 *      buttons, and their coming back with Prime's controls. It needs Widevine, borrowed from
 *      your own Chrome profile (cdp.mjs); without it those checks fail with "no video".
 *
 * Titles come and go from Prime: if one is gone, pick another (FREE needs a free title).
 *
 *   npm run smoke:prime
 *   SHOTS=/tmp/shots npm run smoke:prime     # also saves screenshots
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './cdp.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SEASON = 'https://www.primevideo.com/detail/0MH8J2JDK6ON337ZFPS114ZUQQ'; // Signal, season 2 of 2 (5 episodes)
const FILM = 'https://www.primevideo.com/detail/0LZE6VBB9ZOX939G8NKPPDTFEV'; // Prem Keetanu
const RANGES = 'https://www.primevideo.com/detail/0J1PEHY8YWITHZ9I3F15SVZE2M'; // NARUTO S1 of 2: 80 episodes, in ranges 1-24 … 73-80
const FREE = process.env.PRIME_FREE || 'https://www.primevideo.com/detail/0IB27R42T5P1TMMT42WHDA1DPO?autoplay=1&t=0'; // Beast Games S3 E1

const browser = await launch({ widevine: true });
const { open, evaluate, waitFor, send } = browser;
const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: !!ok, detail });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const settled = async (s, expr) => (await waitFor(s, `!document.querySelector('[data-obf-revealing]')`, 4000), evaluate(s, expr));
const shot = async (s, name, opts) => process.env.SHOTS && writeFileSync(join(process.env.SHOTS, name), await browser.screenshot(s, opts));
const mouse = (s, x, y, type = 'mouseMoved') => send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 }, s);
const click = async (s, x, y) => (await mouse(s, x, y, 'mousePressed'), await mouse(s, x, y, 'mouseReleased'));
let exitCode = 1;

const SHOWN = `const shown = (el) => { if (!el) return false; for (let e = el; e; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.opacity === '0' || cs.visibility === 'hidden' || cs.display === 'none') return false; } return el.getClientRects().length > 0; };`;

// A title's page: runtimes (Prime's and our stand-ins), the season count and picker, the episodes.
const PAGE = `(() => { ${SHOWN}
  const runtimes = [...document.querySelectorAll('[data-automation-id="runtime-badge"], [data-testid="episode-runtime"]')].filter((e) => !e.closest('.obf-pv-badge'));
  const ours = [...document.querySelectorAll('.obf-pv-badge')];
  // "2 seasons" is written three times: twice by the title (one for narrow windows), once under Details.
  const counts = [...document.querySelectorAll('[data-testid="atf-component-next-gen"] span, #tab-content-details span')].filter((e) => !e.children.length && /^\\d+ seasons?$/i.test(e.textContent.trim()));
  const count = counts.find(shown) || counts[0];
  const picker = [...document.querySelectorAll('[data-testid="dp-season-selector"] li:not(.obf-picker-note)')];
  const eps = [...document.querySelectorAll('li[data-testid="episode-list-item"]')];
  const header = document.querySelector('#tab-content-episodes [data-obf-ser-count]');
  const note = document.querySelector('.obf-series-note');
  const items = [...document.querySelectorAll('[data-obf-item]')];
  return {
    runtimes: runtimes.length, runtimesShown: runtimes.filter(shown).map((e) => e.textContent.trim()),
    ours: ours.length, oursShown: ours.filter(shown).length,
    labels: [...new Set(ours.filter(shown).map((b) => (b.matches('[data-label]') ? b : b.querySelector('[data-label]'))?.getAttribute('data-label')))],
    count: count ? (count.getAttribute('data-obf-ser-count') ?? count.textContent.trim()) : null,
    countDrawn: count && count.hasAttribute('data-obf-ser-count') ? getComputedStyle(count, '::after').content : null,
    countAria: count ? count.getAttribute('aria-label') : null,
    counts: counts.length, countsMasked: counts.filter((e) => e.hasAttribute('data-obf-ser-count')).length, countsShown: counts.filter(shown).length,
    seasons: picker.length, seasonsListed: picker.filter((li) => getComputedStyle(li).display !== 'none').map((li) => (li.querySelector('a') || li).textContent.replace(/^.*?(?=Season)/, '').trim()),
    header: header ? header.getAttribute('data-obf-ser-count') : null,
    episodes: eps.length, episodesShown: eps.filter(shown).length,
    note: note && shown(note) ? [...note.querySelectorAll('button')].map((b) => b.dataset.more) : null,
    items: items.length, reveal: items.filter((e) => e.dataset.obfItem === 'reveal').length,
    keys: items.map((e) => e.dataset.obfKey.replace(/^\\d+\\|/, '').replace(/\\|$/, '')).slice(0, 8),
    wholeCard: [...document.querySelectorAll('[data-obf-dur]')].some((e) => e.querySelector('img, video')),
  };
})()`;

// The two pickers (episode range, season): what the toggle says, and each entry.
const PICKERS = `(() => { ${SHOWN}
  const listed = (li) => getComputedStyle(li).display !== 'none';
  const read = (input) => { const d = input && input.parentElement; if (!d) return null;
    const label = d.querySelector('label'); const marked = label && (label.hasAttribute('data-obf-ser-count') ? label : label.querySelector('[data-obf-ser-count]'));
    const lis = [...d.querySelectorAll('ul > li')]; const note = d.querySelector('ul > li.obf-picker-note');
    return { toggle: marked ? marked.getAttribute('data-obf-ser-count') : label && label.textContent.trim(), aria: input.getAttribute('aria-label'),
      items: lis.filter((li) => !li.classList.contains('obf-picker-note')).length,
      // As drawn: a masked name is drawn from data-obf-ser-count, its own text hidden.
      listed: lis.filter((li) => !li.classList.contains('obf-picker-note') && listed(li)).map((li) => li.querySelector('[data-obf-ser-count]')?.getAttribute('data-obf-ser-count') ?? li.textContent.replace(/^.*?(?=Season|Episodes)/, '').trim()),
      note: note ? { last: note === lis[lis.length - 1], text: note.querySelector('span')?.textContent.trim(), button: note.querySelector('.obf-series-more')?.textContent.trim() } : null };
  };
  return { range: read(document.querySelector('#av-droplist-pagination-droplist')), season: read(document.querySelector('#av-droplist-av-atf-season-selector')),
    episodesShown: [...document.querySelectorAll('li[data-testid="episode-list-item"]')].filter(shown).length };
})()`;

// The player: Prime's clocks and seek bar, ours, and the video.
const PLAYER = `(() => { ${SHOWN}
  const root = document.querySelector('#dv-web-player');
  const q = (s) => root && root.querySelector(s);
  const vids = root ? [...root.querySelectorAll('video')].filter((v) => (v.currentSrc || '').startsWith('blob:')) : [];
  const v = vids.find((v) => !v.paused && v.readyState > 0) || vids.find((v) => v.readyState > 0) || vids[0];
  const seek = q('input[aria-label="Seek"]');
  const track = document.querySelector('.obf-track');
  const box = track && track.parentElement;
  const clock = document.querySelector('.obf-time-info');
  const html = document.documentElement.classList;
  const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)]; };
  return {
    open: !!root && root.getClientRects().length > 0,
    protect: html.contains('obf-protect'), pending: html.contains('obf-pending'), bar: [...html].filter((c) => c.startsWith('obf-bar-')).join(),
    video: v ? { t: Math.round(v.currentTime * 10) / 10, d: Math.round(v.duration), paused: v.paused, rs: v.readyState } : null,
    controls: !!seek,
    title: [q('.atvwebplayersdk-title-text'), q('.atvwebplayersdk-episode-info')].map((e) => e && e.textContent.trim()),
    elapsed: q('#atvwebplayersdk-time-indicator')?.textContent.trim() ?? null,
    elapsedShown: shown(q('#atvwebplayersdk-time-indicator')),
    remainingShown: shown(q('#atvwebplayersdk-time-remaining-indicator')),
    seekShown: shown(seek), handleShown: shown(q('.atvwebplayersdk-progress-bar-handle')),
    track: !!track && track.isConnected, trackInSeekBox: !!box && box.hasAttribute('data-obf-pv-seek') && !!box.querySelector('input[aria-label="Seek"]'),
    trackShown: shown(track), trackRect: r(track),
    clock: clock && clock.isConnected ? clock.textContent.trim() : null, clockShown: shown(clock), clockRect: r(clock),
    rowRect: r(q('#atvwebplayersdk-time-indicator')?.parentElement), playerRect: r(root),
    skips: [...document.querySelectorAll('.obf-skip')].filter(shown).map((b) => b.getAttribute('aria-label') || b.title),
    // Prime's ±10s and ours, side by side: [button width, circle width].
    skipSizes: [[q('#atvwebplayersdk-skip-forward-button'), 'img, svg'], [document.querySelector('.obf-skip:not(.obf-bar-toggle)'), '.obf-icon-stroke']].map(([b, sel]) => {
      const c = b && b.querySelector(sel);
      return b && c ? [Math.round(b.getBoundingClientRect().width), Math.round(c.getBoundingClientRect().width)] : null;
    }),
  };
})()`;

try {
  const extId = await browser.loadExtension(ROOT);
  const opt = await open(`chrome-extension://${extId}/src/ui/options.html`);
  await waitFor(opt, `!!(window.Obf && Obf.settings)`);
  // Prime's settings: a level, plus anything else, written the way the settings page does.
  const setPrime = (level, extra = {}) => evaluate(opt, `Obf.settings.load().then(raw => {
    let s = Obf.settings.forSite(raw, 'prime');
    ${level ? `s = Obf.presets.apply(s, '${level}');` : ''}
    for (const [k, v] of Object.entries(${JSON.stringify(extra)})) s = Obf.settings.setPath(s, k, v);
    return Obf.settings.save(Obf.settings.commitSite(raw, 'prime', s));
  })`);

  // ---------- 1. A season's page ----------
  const t = await open(SEASON);
  await waitFor(t, `document.querySelectorAll('li[data-testid="episode-list-item"][data-obf-item]').length > 2`, 25000);
  await sleep(1000);
  let r = await settled(t, PAGE);
  check('season page: episode runtimes found and hidden (default level)', r.runtimes > 2 && r.runtimesShown.length === 0, JSON.stringify(r));
  check('season page: only the runtime is marked, never the whole episode', !r.wholeCard);
  check("season page: episodes read with the show's name", r.keys.some((k) => /^Signal · 1\. /.test(k)), JSON.stringify(r.keys));
  check('season page: "2 seasons" reads "? seasons" (and so does its label)', r.counts >= 2 && r.countsMasked === r.counts && r.countsShown >= 1 && r.count === '? seasons' && r.countDrawn === '"? seasons"' && r.countAria === '? seasons', JSON.stringify(r));
  check('season page: "5 episodes" over the list reads "? episodes"', r.header === '? episodes', JSON.stringify(r));
  check('season page: the picker lists seasons 1 and 2 (the one open is the last)', r.seasons === 2 && r.seasonsListed.join() === 'Season 1,Season 2', JSON.stringify(r));
  check('season page: the default lists episode 1 only, then the note (with "Show the next season")', r.episodes === 5 && r.episodesShown === 1 && r.note && r.note.join() === 'episodes,seasons', JSON.stringify(r));
  await shot(t, 'pv-season-default.png', { fullPage: true });

  await setPrime('vague', { 'rules.mode': 'always' });
  await sleep(600);
  r = await settled(t, PAGE);
  check('Vague: stand-ins where the runtimes were, and episodes 1–4', r.oursShown > 2 && r.runtimesShown.length === 0 && r.episodesShown === 4, JSON.stringify(r));
  await evaluate(t, `document.querySelector('.obf-series-more[data-more="episodes"]').click()`);
  await sleep(300);
  r = await settled(t, PAGE);
  check('Vague: "Show the next 3" lists all 5', r.episodesShown === 5, JSON.stringify(r));
  await shot(t, 'pv-season-vague.png', { fullPage: true });

  await setPrime('peek');
  await sleep(600);
  r = await settled(t, PAGE);
  check('Rounding: rounded runtimes, "2 seasons" and every episode shown, no note', r.oursShown === r.runtimes && r.labels.every((l) => l.startsWith('~')) && r.count === '2 seasons' && r.countsMasked === 0 && r.episodesShown === 5 && !r.note && r.header == null, JSON.stringify(r));
  // From here: Vague, with the padded bar showing.
  await setPrime('vague', { 'player.showBar': true });

  // ---------- 2. A film's page ----------
  const f = await open(FILM);
  await waitFor(f, `!!document.querySelector('[data-testid="atf-component-next-gen"][data-obf-item]')`, 25000);
  await sleep(800);
  r = await evaluate(f, PAGE);
  check('film page: its runtime badges are found and hidden, stand-ins in their place', r.runtimes >= 2 && r.runtimesShown.length === 0 && r.oursShown >= 1 && r.labels.length > 0, JSON.stringify(r));
  check("film page: read by the film's name", r.keys.includes('Prem Keetanu'), JSON.stringify(r.keys));

  // ---------- 2b. A long season, in episode ranges ----------
  const n = await open(RANGES);
  await waitFor(n, `!!document.querySelector('#av-droplist-pagination-droplist') && !!document.querySelector('li[data-testid="episode-list-item"][data-obf-item]')`, 25000);
  await sleep(1000);
  let k = await settled(n, PICKERS);
  check('ranges: the toggle reads "Episodes 1–?" (and so does its label)', k.range && k.range.toggle === 'Episodes 1–?' && /Episode 1–\? are selected/.test(k.range.aria), JSON.stringify(k));
  check('ranges: no range after the open one is listed, and the list ends by saying so', k.range && k.range.items >= 3 && k.range.listed.join() === 'Episodes 1–?' &&
    k.range.note && k.range.note.last && k.range.note.text === 'Later episodes (if any) hidden by Obfuscator' && k.range.note.button === 'Show the next range', JSON.stringify(k));
  check('ranges: the season picker lists season 1 only, and ends by saying so', k.season && k.season.items === 2 && k.season.listed.join() === 'Season 1' &&
    k.season.note && k.season.note.last && k.season.note.text === 'Later seasons (if any) hidden by Obfuscator' && k.season.note.button === 'Show the next season', JSON.stringify(k));
  await evaluate(n, `document.querySelector('#av-droplist-pagination-droplist').click()`);
  await sleep(400);
  await shot(n, 'pv-ranges-open.png');
  await evaluate(n, `document.querySelector('#av-droplist-pagination-droplist ~ ul .obf-series-more').click()`);
  await sleep(500);
  k = await settled(n, PICKERS);
  check('ranges: "Show the next range" lists range 2 (as "Episodes 25–?")', k.range.listed.join() === 'Episodes 1–?,Episodes 25–?' && k.range.note && k.range.note.last, JSON.stringify(k));
  await evaluate(n, `[...document.querySelectorAll('#av-droplist-pagination-droplist ~ ul > li:not(.obf-picker-note) a')][1].click()`);
  await waitFor(n, `/25/.test(document.querySelector('#av-droplist-pagination-droplist').getAttribute('aria-label'))`, 8000);
  await sleep(800);
  k = await settled(n, PICKERS);
  check('ranges: picking range 2 opens it, the toggle and label follow ("Episodes 25–?")', k.range.toggle === 'Episodes 25–?' && /Episode 25–\? are selected/.test(k.range.aria) && k.episodesShown > 0, JSON.stringify(k));
  await setPrime('peek');
  await sleep(600);
  k = await settled(n, PICKERS);
  check('Rounding: every range and season listed, as Prime writes them, no note', k.range.listed.length === k.range.items && !k.range.note && /^Episodes \d+-\d+$/.test(k.range.toggle) &&
    k.season.listed.length === 2 && !k.season.note, JSON.stringify(k));
  await setPrime('vague', { 'player.showBar': true });

  // ---------- 3. The player ----------
  const p = await open(FREE);
  const playing = await waitFor(p, `[...document.querySelectorAll('#dv-web-player video')].some((v) => !v.paused && v.currentTime > 1 && (v.currentSrc || '').startsWith('blob:'))`, 45000);
  check('player: a free title plays (Widevine found)', playing, JSON.stringify(await evaluate(p, PLAYER)));
  if (playing) {
    // Wait out any ads at the start: their length isn't the title's.
    await waitFor(p, `(() => { const v = [...document.querySelectorAll('#dv-web-player video')].find((v) => !v.paused); return v && v.duration > 600; })()`, 90000);
    const box = await evaluate(p, `(() => { const b = document.querySelector('#dv-web-player').getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()`);
    const wake = async () => {
      for (let i = 0; i < 6; i++) {
        await mouse(p, box[0] + (i % 2 ? 40 : -40), box[1] + i * 5);
        if (await waitFor(p, `!!document.querySelector('#dv-web-player input[aria-label="Seek"]')`, 700)) {
          // Ours are put back a moment after Prime draws its controls.
          await waitFor(p, `!document.documentElement.classList.contains('obf-protect') || !!document.querySelector('#dv-web-player .obf-time-info')`, 1500);
          await sleep(200);
          return true;
        }
      }
      return false;
    };
    check('player: the controls show on mouse move', await wake());
    // Prime fills in the title a moment after the rest.
    await waitFor(p, `!!document.querySelector('#dv-web-player .atvwebplayersdk-title-text')?.textContent.trim()`, 5000);
    await waitFor(p, `!!document.querySelector('.obf-time-info')?.isConnected && !!document.querySelector('#dv-web-player .obf-track')`, 3000);
    let s = await evaluate(p, PLAYER);
    check('player: protected, with the title on show', s.protect && s.title[0] === 'Beast Games' || (s.protect && !!s.title[0] && !!process.env.PRIME_FREE), JSON.stringify(s));
    check("player: Prime's time remaining hidden, ours in its row", !s.remainingShown && s.clockShown && s.clock && s.rowRect &&
      s.clockRect[1] + s.clockRect[3] > s.rowRect[1] && s.clockRect[1] < s.rowRect[1] + s.rowRect[3], JSON.stringify(s));
    check('player: our clock stays inside the player', s.clockRect && s.clockRect[0] + s.clockRect[2] <= s.playerRect[0] + s.playerRect[2], JSON.stringify(s));
    check("player: Prime's elapsed time kept (Show elapsed time is on)", s.elapsedShown, JSON.stringify(s));
    check("player: Prime's seek bar hidden, our track in its box", !s.seekShown && !s.handleShown && s.trackShown && s.trackInSeekBox && s.trackRect[2] > 100, JSON.stringify(s));
    check('player: our skip buttons are there', s.skips.length >= 2, JSON.stringify(s));
    const [theirs, ours] = s.skipSizes;
    check("player: our skip buttons are Prime's size (button, and the circle within a few pixels)", theirs && ours && theirs[0] === ours[0] && Math.abs(theirs[1] - ours[1]) <= 3, JSON.stringify(s.skipSizes));
    await shot(p, 'pv-player.png');

    // A skip button moves the video (Prime lets a script set currentTime). Prime pauses a
    // moment to load the new spot, then plays on.
    const before = s.video.t;
    await evaluate(p, `[...document.querySelectorAll('.obf-skip')].find((b) => /forward 1 minute/i.test(b.getAttribute('aria-label') || '')).click()`);
    const t0 = Date.now();
    const resumed = await waitFor(p, `[...document.querySelectorAll('#dv-web-player video')].some((v) => !v.paused && v.readyState >= 3 && v.currentTime > ${before + 55})`, 15000);
    const took = Date.now() - t0;
    await wake();
    s = await evaluate(p, PLAYER);
    check('player: "Forward 1 minute" seeks ahead, and the video plays on', resumed && s.video.t > before + 55 && s.video.t < before + 75 && !s.video.paused, `${before} → ${JSON.stringify(s.video)} in ${took}ms`);
    check("player: Prime's elapsed time agrees with the video", (() => {
      const m = /^(?:(\d+):)?(\d+):(\d+)$/.exec(s.elapsed || '');
      return m && Math.abs((+(m[1] || 0)) * 3600 + +m[2] * 60 + +m[3] - s.video.t) < 4;
    })(), JSON.stringify(s));

    await setPrime('vague', { 'player.showBar': true, 'player.showElapsed': false });
    await sleep(600);
    await wake();
    s = await evaluate(p, PLAYER);
    check('player: with "Show elapsed time" off, Prime\'s elapsed time is hidden too', !s.elapsedShown && !s.remainingShown && s.clockShown, JSON.stringify(s));

    // Prime takes its controls off the page while you watch, and draws them anew: ours come back.
    await mouse(p, 5, 5);
    const gone = await waitFor(p, `!document.querySelector('#dv-web-player input[aria-label="Seek"]')`, 15000);
    s = await evaluate(p, PLAYER);
    check('player: the controls go away while watching (and the title stays known)', gone && s.protect && !s.pending, JSON.stringify(s));
    await wake();
    await waitFor(p, `!!document.querySelector('#dv-web-player [data-obf-pv-seek] .obf-track')`, 3000);
    s = await evaluate(p, PLAYER);
    check('player: when they come back, so do our track, clock and buttons', s.trackInSeekBox && s.trackShown && s.clockShown && s.skips.length >= 2 && !s.remainingShown && !s.seekShown, JSON.stringify(s));

    // The bar off (the default): no bar at all, only the buttons (one shows the padded bar).
    await setPrime('vague', { 'player.showBar': false });
    await sleep(600);
    await wake();
    s = await evaluate(p, PLAYER);
    check('player: with the bar off, neither bar shows; the skip buttons stay', !s.seekShown && !s.trackShown && s.skips.length >= 2, JSON.stringify(s));
    // Normal: Prime's own bar.
    await setPrime('vague', { 'player.progressBar': 'native' });
    await sleep(600);
    await wake();
    s = await evaluate(p, PLAYER);
    check("player: Normal shows Prime's bar (time remaining still hidden)", s.seekShown && !s.track && !s.remainingShown, JSON.stringify(s));
    await setPrime('peek');
    await sleep(600);
    await wake();
    s = await evaluate(p, PLAYER);
    check('player: Rounding rounds our clock ("~51 min"), Prime\'s time remaining stays hidden', s.protect && /~/.test(s.clock) && s.clockShown && !s.remainingShown && s.elapsedShown, JSON.stringify(s));
  }

  const extErrors = browser.errors.filter((e) => /chrome-extension:/.test(e.text + e.url));
  check('no extension errors', extErrors.length === 0, extErrors.map((e) => e.text).join(' | '));
  exitCode = results.every((r) => r.ok) ? 0 : 1;
} catch (e) {
  check('harness', false, e.stack || String(e));
} finally {
  for (const r of results) console.log(`${r.ok ? '✓' : '✗'} ${r.name}${r.detail ? `  (${r.detail})` : ''}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  browser.close();
  setTimeout(() => process.exit(exitCode), 400);
}
