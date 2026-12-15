/*
 * Live check against real youtube.com (needs network; YouTube changes often, so this is
 * the test that tells you a selector went stale). Loads the extension unmodified.
 *
 *   npm run smoke:live
 *   SHOTS=/tmp/shots npm run smoke:live     # also saves screenshots
 *   PLAYLIST_URL='https://www.youtube.com/watch?v=…&list=…' npm run smoke:live
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './cdp.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// A long public let's-play playlist (86 parts, the last titled "… FINALE …").
const WATCH = process.env.PLAYLIST_URL || 'https://www.youtube.com/watch?v=Hx6ETfVOMb0&list=PL-ec1vuqoUzZDl41HsLZrsm6TeR-XWtWt';
const LIST = new URL(WATCH).searchParams.get('list');

const browser = await launch();
const { open, evaluate, waitFor } = browser;
const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: !!ok, detail });
let exitCode = 1;

try {
  const extId = await browser.loadExtension(ROOT);
  // "Every video": these checks are about hiding itself, on every card (Auto, the
  // default, would show the lengths of sidebar videos that aren't stories).
  const setup = await open(`chrome-extension://${extId}/src/ui/options.html`);
  await waitFor(setup, `!!(window.Obf && Obf.settings)`);
  await evaluate(setup, `Obf.settings.updateFor('youtube', 'rules.mode', 'always')`);
  const s = await open(WATCH);
  check('watch page protected', await waitFor(s, `document.documentElement.classList.contains('obf-protect')`, 20000));
  check('playlist panel rendered', await waitFor(s, `!!document.querySelector('ytd-playlist-panel-video-renderer[selected]')`, 20000));
  await new Promise((r) => setTimeout(r, 1500));

  const header = await evaluate(s, `(() => {
    const el = [...document.querySelectorAll('ytd-playlist-panel-renderer yt-formatted-string.index-message')].find(e => e.offsetParent);
    return el ? { attr: el.getAttribute('data-obf-plpos'), after: getComputedStyle(el, '::after').content, text: el.textContent,
                  size: getComputedStyle(el).fontSize } : null;
  })()`);
  check('panel header shows "N / ?"', header && /^"\d+ \/ \?"$/.test(header.after) && header.size === '0px', JSON.stringify(header));

  const btn = await evaluate(s, `document.querySelector('#movie_player .ytp-playlist-menu-button-text')?.getAttribute('data-obf-plpos') ?? 'missing'`);
  check('player playlist button masked', /^\d+$/.test(btn), `data-obf-plpos=${btn}`);

  const list = await evaluate(s, `(() => {
    const p = [...document.querySelectorAll('ytd-playlist-panel-renderer')].find(e => e.offsetParent);
    if (!p) return null; // YouTube sometimes doesn't load the panel in headless runs; just rerun
    const items = [...p.querySelectorAll('#items > ytd-playlist-panel-video-renderer')];
    const shown = items.filter(i => getComputedStyle(i).display !== 'none');
    return { total: items.length, shown: shown.length, lastShown: shown.at(-1)?.querySelector('#video-title')?.textContent.trim(),
             note: p.querySelector('#items + .obf-later')?.textContent || '' };
  })()`);
  // Default level (Blackout) lists no upcoming parts.
  check('panel lists only the current part', list && list.total > 2 && list.shown === 1, JSON.stringify(list));
  check('"later videos hidden" note shown', list && /Later videos hidden/.test(list.note));

  check('player duration hidden', await evaluate(s, `getComputedStyle(document.querySelector('.ytp-time-duration')).display === 'none'`));
  check('skip buttons + bar toggle mounted', await waitFor(s, `document.querySelectorAll('.ytp-left-controls .obf-skip').length === 5`, 15000));
  check('bar off by default', await evaluate(s, `!document.querySelector('.obf-track') && getComputedStyle(document.querySelector('.ytp-progress-bar')).visibility === 'hidden'`));
  await evaluate(s, `document.querySelector('.obf-bar-toggle').click()`);
  check('toggle mounts the fake track', await waitFor(s, `!!document.querySelector('.ytp-progress-bar-container > .obf-track')`, 5000));
  if (process.env.SHOTS) {
    // Show the controls (they auto-hide) and crop to the bottom of the player.
    await evaluate(s, `document.querySelector('#movie_player').classList.remove('ytp-autohide')`);
    const r = await evaluate(s, `(() => { const b = document.querySelector('#movie_player').getBoundingClientRect(); return { x: b.x, y: b.bottom - 90, width: b.width, height: 90 }; })()`);
    const { data } = await browser.send('Page.captureScreenshot', { format: 'png', clip: { ...r, scale: 1.5 } }, s);
    writeFileSync(join(process.env.SHOTS, 'live-controls.png'), Buffer.from(data, 'base64'));
  }

  const thumbs = await evaluate(s, `(() => {
    // Shown = nothing up the tree has opacity 0. Badges without digits ("LIVE", "Mix") may show.
    const shown = (el) => { for (; el; el = el.parentElement) if (getComputedStyle(el).opacity === '0') return false; return true; };
    const badges = [...document.querySelectorAll('yt-thumbnail-badge-view-model')];
    const timed = badges.filter(b => /\\d/.test(b.textContent));
    const lockups = [...document.querySelectorAll('yt-lockup-view-model[data-obf-key]')];
    return { badges: badges.length, timed: timed.length, visible: timed.filter(shown).map(b => b.textContent.trim()),
             safeShown: [...new Set(badges.filter(b => !/\\d/.test(b.textContent) && shown(b)).map(b => b.textContent.trim()))],
             lockups: lockups.length, withChannel: lockups.filter(l => !l.dataset.obfKey.endsWith('|')).length };
  })()`);
  check('sidebar duration badges hidden', thumbs.timed > 0 && thumbs.visible.length === 0, JSON.stringify(thumbs));
  check('channel names read from new cards', thumbs.lockups > 0 && thumbs.withChannel === thumbs.lockups, JSON.stringify(thumbs));
  if (process.env.SHOTS) writeFileSync(join(process.env.SHOTS, 'live-watch.png'), await browser.screenshot(s));
  check('no whole thumbnail tagged as a duration', await evaluate(s, `![...document.querySelectorAll('[data-obf-dur]')].some(e => e.querySelector('img, video'))`));

  // --- Levels on the real page ---
  const opt = await open(`chrome-extension://${extId}/src/ui/options.html`);
  await waitFor(opt, `document.querySelectorAll('#level-cards input').length === 4`);
  const pick = async (id) => {
    await evaluate(opt, `document.querySelector('#level-cards input[value=${id}]').click()`);
    // Saved (not just ticked) for YouTube, which the settings page opens on.
    await waitFor(opt, `Obf.settings.load().then(s => Obf.presets.current(Obf.settings.forSite(s, 'youtube'), 'youtube') === '${id}')`);
  };
  const badgeReport = `(() => {
    const out = [];
    for (const real of document.querySelectorAll('yt-lockup-view-model yt-thumbnail-badge-view-model')) {
      const box = real.closest('yt-thumbnail-view-model, .ytLockupViewModelContentImage');
      const ours = box && box.closest('yt-lockup-view-model').querySelector('.obf-badge');
      if (!ours) { out.push({ real: real.textContent.trim(), ours: null }); continue; }
      const t = box.getBoundingClientRect(), b = ours.getBoundingClientRect();
      out.push({ real: real.textContent.trim(), ours: ours.getAttribute('data-label'), shown: getComputedStyle(ours).display !== 'none',
        inside: b.width > 0 && b.right <= t.right + 1 && b.bottom <= t.bottom + 1 && b.left >= t.left && b.top >= t.top,
        rects: [t, b].map(r => [r.left, r.top, r.width, r.height].map(Math.round).join(',')),
        realHidden: getComputedStyle(real).opacity === '0' });
    }
    return out;
  })()`;

  await pick('vague');
  await waitFor(s, `!!document.querySelector('.obf-badge')`, 8000);
  await new Promise((r) => setTimeout(r, 800));
  const vague = (await evaluate(s, badgeReport)).filter((b) => /^\d+:\d\d/.test(b.real));
  const words = new Set(['Short', 'Medium', 'Long', 'Very long']);
  check('vague: every sidebar card has a word badge', vague.length > 0 && vague.every((b) => words.has(b.ours) && b.shown && b.realHidden),
    JSON.stringify(vague.slice(0, 4)) + ` (${vague.length} cards)`);
  check('vague: badges sit inside the thumbnail', vague.every((b) => b.inside), JSON.stringify(vague.filter((b) => !b.inside).slice(0, 3)));
  const clock = await evaluate(s, `(() => { const el = document.querySelector('#movie_player .ytp-time-contents .obf-time-info');
    return el ? { text: el.textContent, prev: el.previousElementSibling?.className, shown: !el.hidden && el.getBoundingClientRect().width > 0 } : null; })()`);
  check('vague: player clock shows words', clock && /^ \/ (Short|Medium|Long|Very long) · (Nearly there|Some time left|Under an hour|Over an hour)$/.test(clock.text) && clock.shown,
    JSON.stringify(clock));
  if (process.env.SHOTS) {
    await evaluate(s, `document.querySelector('#movie_player').classList.remove('ytp-autohide')`);
    writeFileSync(join(process.env.SHOTS, 'live-vague.png'), await browser.screenshot(s));
  }

  // Colour coding on top of Vague: each word gets its colour, in the sidebar and the player.
  await evaluate(opt, `Obf.settings.updateFor('youtube', 'display.colorCode', true)`);
  await waitFor(s, `!!document.querySelector('.obf-badge[data-tint]')`, 8000);
  await new Promise((r) => setTimeout(r, 800));
  const tints = await evaluate(s, `[...document.querySelectorAll('yt-lockup-view-model .obf-badge')].map(b => ({ word: b.getAttribute('data-label'), bg: getComputedStyle(b).backgroundColor, fg: getComputedStyle(b).color }))`);
  const expected = { Short: 'rgb(187, 247, 208)', Medium: 'rgb(74, 222, 128)', Long: 'rgb(251, 191, 36)', 'Very long': 'rgb(248, 113, 113)' };
  check('colour: every sidebar badge has the colour of its word', tints.length > 0 && tints.every((t) => t.bg === expected[t.word] && t.fg === 'rgb(15, 15, 15)'),
    JSON.stringify(tints.filter((t) => t.bg !== expected[t.word]).slice(0, 3)) + ` (${tints.length} badges, ${new Set(tints.map((t) => t.word)).size} different words)`);
  const pills = await evaluate(s, `(() => { const p = document.querySelector('#movie_player'); const q = (c) => p.querySelector(c);
    return { text: q('.obf-time-info')?.textContent, total: q('.obf-time-total')?.textContent, totalBg: getComputedStyle(q('.obf-time-total')).backgroundColor,
      left: q('.obf-time-left')?.textContent, leftBg: getComputedStyle(q('.obf-time-left')).backgroundColor }; })()`);
  const leftColors = { 'Nearly there': expected.Short, 'Some time left': expected.Medium, 'Under an hour': expected.Long, 'Over an hour': expected['Very long'] };
  check('colour: player total and time left are pills in matching colours', pills && pills.totalBg === expected[pills.total] && pills.leftBg === leftColors[pills.left], JSON.stringify(pills));
  if (process.env.SHOTS) {
    await evaluate(s, `document.querySelector('#movie_player').classList.remove('ytp-autohide')`);
    writeFileSync(join(process.env.SHOTS, 'live-colour.png'), await browser.screenshot(s));
    const r = await evaluate(s, `(() => { const b = document.querySelector('#movie_player').getBoundingClientRect(); return { x: b.x, y: b.bottom - 90, width: b.width, height: 90 }; })()`);
    const { data } = await browser.send('Page.captureScreenshot', { format: 'png', clip: { ...r, scale: 1.5 } }, s);
    writeFileSync(join(process.env.SHOTS, 'live-colour-controls.png'), Buffer.from(data, 'base64'));
  }
  await evaluate(opt, `Obf.settings.updateFor('youtube', 'display.colorCode', false)`);
  check('colour off: tints are removed', await waitFor(s, `!document.querySelector('.obf-badge[data-tint], .obf-time-info [data-obf-pill]')`, 5000));

  // Decoy is a switch on top of a level. On Rounding the badges stay rounded…
  await pick('peek');
  await evaluate(opt, `Obf.settings.updateFor('youtube', 'display.decoy', true)`);
  await new Promise((r) => setTimeout(r, 1200));
  const peek = (await evaluate(s, badgeReport)).filter((b) => /^\d+:\d\d/.test(b.real));
  check('decoy on Rounding: sidebar badges still read rounded', peek.length > 0 && peek.every((b) => /^~/.test(b.ours || '') && b.realHidden), JSON.stringify(peek.slice(0, 4)));
  check('decoy on Rounding: still the Rounding level', await evaluate(opt, `document.querySelector('#level-cards input:checked')?.value === 'peek'`));
  // …and with the clock style the wrong numbers are visible.
  await evaluate(opt, `Obf.settings.load().then(raw => { const s = Obf.settings.forSite(raw, 'youtube'); Object.assign(s.display, { thumbnails: 'exact', playerTotal: 'exact', timeLeft: 'exact' }); return Obf.settings.save(Obf.settings.commitSite(raw, 'youtube', s)); })`);
  await new Promise((r) => setTimeout(r, 1200));
  const decoy = (await evaluate(s, badgeReport)).filter((b) => /^\d+:\d\d/.test(b.real));
  const wrong = decoy.filter((b) => /^\d+:\d\d/.test(b.ours || '') && b.ours !== b.real && b.realHidden);
  check('decoy clocks: sidebar shows wrong-but-believable clocks', decoy.length > 0 && wrong.length === decoy.length, JSON.stringify(decoy.slice(0, 4)));
  const secs = (t) => t.split(':').reduce((a, n) => a * 60 + Number(n), 0);
  const shorter = wrong.filter((b) => secs(b.ours) < secs(b.real)).length;
  check('decoy clocks: some shorter, some longer', wrong.length < 4 || (shorter > 0 && shorter < wrong.length), `${shorter} shorter of ${wrong.length}`);
  // The player can briefly have no video (YouTube swaps it out); wait until it shows a clock again.
  const clockBack = `/left$/.test(document.querySelector('#movie_player .obf-time-info')?.textContent || '')`;
  if (!(await waitFor(s, clockBack, 15000))) {
    // Headless YouTube sometimes leaves the player with no video loaded; a reload brings it back.
    await evaluate(s, `location.reload()`);
    await new Promise((r) => setTimeout(r, 2000));
    await waitFor(s, clockBack, 25000);
  }
  const fake = await evaluate(s, `(() => { const p = document.querySelector('#movie_player');
    const v = p.querySelector('video'); return { ours: p.querySelector('.obf-time-info')?.textContent, realShown: getComputedStyle(p.querySelector('.ytp-time-duration')).display !== 'none', ad: p.classList.contains('ad-showing'), dur: v && v.duration, t: v && v.currentTime, cls: document.documentElement.className }; })()`);
  check('decoy clocks: player shows a wrong total, real one hidden', fake && /^ \/ [\d:]+ · [\d:]+ left$/.test(fake.ours || '') && !fake.realShown, JSON.stringify(fake));
  if (process.env.SHOTS) writeFileSync(join(process.env.SHOTS, 'live-decoy.png'), await browser.screenshot(s));
  await evaluate(opt, `Obf.settings.updateFor('youtube', 'display.decoy', false)`);

  // Off (the stop before Rounding) leaves the page as YouTube made it.
  await pick('off');
  check('off: real badges and the real total are back', await waitFor(s, `(() => { const real = [...document.querySelectorAll('yt-lockup-view-model yt-thumbnail-badge-view-model')];
    return !document.documentElement.classList.contains('obf-on') && !document.querySelector('.obf-badge') && real.length > 0 && real.every(b => getComputedStyle(b).opacity !== '0')
      && getComputedStyle(document.querySelector('#movie_player .ytp-time-duration')).display !== 'none'; })()`, 6000));

  await pick('blackout');
  check('blackout again: stand-ins gone (playlists say "Playlist")', await waitFor(s, `!document.querySelector('.obf-badge:not([data-style=playlist])') && [...document.querySelectorAll('.obf-badge[data-style=playlist]')].every(b => b.getAttribute('data-label') === 'Playlist')`, 5000));

  // Playlist sizes on thumbnails: "38 videos" becomes "Playlist" at Blackout, words at Vague, "~40 videos" at Rounding.
  const pls = await open('https://www.youtube.com/results?search_query=pokemon+adventures+red&sp=EgIQAw%253D%253D');
  await waitFor(pls, `!!document.querySelector('[data-obf-videos]')`, 20000);
  await new Promise((r) => setTimeout(r, 1000));
  const plLabels = () => evaluate(pls, `[...document.querySelectorAll('yt-lockup-view-model')].map(l => { const real = l.querySelector('yt-thumbnail-badge-view-model[data-obf-videos]'); const ours = l.querySelector('.obf-badge[data-style=playlist]');
    return real && { n: real.getAttribute('data-obf-videos'), real: real.textContent.trim(), realHidden: getComputedStyle(real.closest('yt-thumbnail-overlay-badge-view-model')).opacity === '0', ours: ours && getComputedStyle(ours).display !== 'none' ? ours.getAttribute('data-label') : null }; }).filter(Boolean)`);
  let pl = await plLabels();
  check('playlists at Blackout: "Playlist" instead of the size', pl.length > 0 && pl.every((p) => p.ours === 'Playlist' && p.realHidden), JSON.stringify(pl.slice(0, 3)));
  // Their first videos are listed as "title · 24:30".
  const lines = await evaluate(pls, `[...document.querySelectorAll('yt-lockup-view-model .ytContentMetadataViewModelMetadataText a[href*="/watch"]')].filter(a => /·\\s*\\d+:\\d\\d$/.test(a.textContent)).map(a => ({ text: a.textContent, shown: getComputedStyle(a).fontSize === '0px' ? getComputedStyle(a, '::before').content : a.textContent }))`);
  check('playlists at Blackout: their video lines lose the lengths', lines.length > 0 && lines.every((l) => !/\d+:\d\d/.test(l.shown)), JSON.stringify(lines.slice(0, 2)));
  const full = await evaluate(pls, `(() => { const a = document.querySelector('yt-lockup-view-model .ytContentMetadataViewModelMetadataText a[href^="/playlist?list="]'); if (!a) return null; const cs = getComputedStyle(a); return { text: a.textContent, display: cs.display, height: cs.height, bg: cs.backgroundColor }; })()`);
  check('"View full playlist" is a button', full && full.display === 'inline-flex' && full.height === '32px' && full.bg !== 'rgba(0, 0, 0, 0)', JSON.stringify(full));
  await pick('vague');
  await waitFor(pls, `!!document.querySelector('.obf-badge[data-style=playlist][data-label$=" playlist"]')`, 5000);
  pl = await plLabels();
  check('playlists at Vague: a word for the size', pl.length > 0 && pl.every((p) => /^(Short|Medium|Long|Very long) playlist$/.test(p.ours) && p.realHidden), JSON.stringify(pl.slice(0, 3)));
  await pick('peek');
  await waitFor(pls, `!!document.querySelector('.obf-badge[data-style=playlist][data-label$=" videos"]')`, 5000);
  pl = await plLabels();
  check('playlists at Rounding: a rounded size', pl.length > 0 && pl.every((p) => /^(~\d+|A few) videos$/.test(p.ours) && p.realHidden && String(p.real).replace(/[,.]/g, "").includes(p.n)), JSON.stringify(pl.slice(0, 3)));
  await evaluate(opt, `Obf.settings.updateFor('youtube', 'display.colorCode', true)`);
  const plTint = `[...document.querySelectorAll('.obf-badge[data-style=playlist]')].map(b => ({ n: Number(b.closest('yt-thumbnail-view-model')?.querySelector('[data-obf-videos]')?.getAttribute('data-obf-videos')), bg: getComputedStyle(b).backgroundColor }))`;
  await waitFor(pls, `!!document.querySelector('.obf-badge[data-style=playlist][data-tint]')`, 5000);
  const heat = { 0: 'rgb(187, 247, 208)', 1: 'rgb(74, 222, 128)', 2: 'rgb(251, 191, 36)', 3: 'rgb(248, 113, 113)' };
  const tinted = await evaluate(pls, plTint);
  check('playlists with colour coding: tinted by size', tinted.length > 0 && tinted.every((t) => t.bg === heat[t.n <= 10 ? 0 : t.n <= 30 ? 1 : t.n <= 100 ? 2 : 3]), JSON.stringify(tinted.slice(0, 4)));
  if (process.env.SHOTS) writeFileSync(join(process.env.SHOTS, 'live-playlists.png'), await browser.screenshot(pls, { width: 800, height: 760 }));
  await evaluate(opt, `Obf.settings.updateFor('youtube', 'display.colorCode', false)`);
  await pick('blackout');

  const p = await open(`https://www.youtube.com/playlist?list=${LIST}`);
  await waitFor(p, `!!document.querySelector('[data-obf-count]')`, 20000);
  await new Promise((r) => setTimeout(r, 1500));
  // body.innerText only contains rendered text, so this is what the user can actually see.
  const counts = await evaluate(p, `({ marked: document.querySelectorAll('[data-obf-count]').length,
    visible: (document.body.innerText.match(/\\d[\\d,]* videos/g) || []) })`);
  check('"N videos" hidden on playlist page', counts.marked > 0 && counts.visible.length === 0, JSON.stringify(counts));
  if (process.env.SHOTS) writeFileSync(join(process.env.SHOTS, 'live-playlist.png'), await browser.screenshot(p));
  // The page as one series: nothing watched in this fresh profile, so Blackout lists part 1 only.
  const plRows = `[...document.querySelectorAll('ytd-browse[page-subtype="playlist"] #primary yt-lockup-view-model')]`;
  const plShown = () => evaluate(p, `(() => { const all = ${plRows}; return all.filter(r => r.offsetParent).length + '/' + all.length; })()`);
  check('playlist page: Blackout lists only part 1', await waitFor(p, `(() => { const all = ${plRows}; return all.length > 10 && all.filter(r => r.offsetParent).length === 1; })()`, 8000), await plShown());
  check('playlist page: "Later videos hidden" note with its button', /Later videos hidden by Obfuscator\s*Show the next 3/.test(await evaluate(p, `document.querySelector('[data-obf-pl-list] + .obf-later')?.textContent || ''`)));
  await evaluate(p, `document.querySelector('[data-obf-pl-list] + .obf-later button').click()`);
  check('playlist page: "Show the next 3" lists parts 2–4', await waitFor(p, `${plRows}.filter(r => r.offsetParent).length === 4`, 5000), await plShown());
  if (process.env.SHOTS) writeFileSync(join(process.env.SHOTS, 'live-playlist-more.png'), await browser.screenshot(p));
  await browser.send('Page.reload', {}, p);
  await waitFor(p, `!!document.querySelector('[data-obf-pl-list] + .obf-later')`, 20000);
  check('playlist page: a reload goes back to part 1 only', await waitFor(p, `(() => { const all = ${plRows}; return all.length > 10 && all.filter(r => r.offsetParent).length === 1; })()`, 8000), await plShown());
  await pick('vague');
  check('playlist page: Vague lists 3 more', await waitFor(p, `${plRows}.filter(r => r.offsetParent).length === 4`, 8000), await plShown());
  // Hovering a row: YouTube swaps its time badge for buttons; ours must stay.
  await waitFor(p, `!!${plRows}[1].querySelector('.obf-badge')`, 8000);
  const rowBadge = `(() => { const b = ${plRows}[1].querySelector('.obf-badge'); return b && getComputedStyle(b).display !== 'none' ? b.getAttribute('data-label') : null; })()`;
  const beforeHover = await evaluate(p, rowBadge);
  const at = await evaluate(p, `(() => { const r = ${plRows}[1].querySelector('yt-thumbnail-view-model').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y }, p);
  await new Promise((r) => setTimeout(r, 1500));
  const hovered = await evaluate(p, `({ label: ${rowBadge}, realGone: !${plRows}[1].querySelector('[data-obf-secs]') })`);
  check('playlist page: a hovered row keeps its badge', !!beforeHover && hovered.label === beforeHover, `${beforeHover} → ${JSON.stringify(hovered)}`);
  if (process.env.SHOTS) writeFileSync(join(process.env.SHOTS, 'live-playlist-hover.png'), await browser.screenshot(p));
  await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 }, p);
  await pick('blackout');

  // Live streams: YouTube's "LIVE" / "Upcoming" badges can't spoil anything, so they stay
  // visible. (Search results show LIVE under the title instead, so use YouTube's Live page.)
  // We hide with opacity: 0; YouTube hides its own spare copies with display: none.
  const lv = await open('https://www.youtube.com/channel/UC4R8DWoMoI7CAwX8_LjQHig');
  await waitFor(lv, `!!document.querySelector('[data-obf-safe]')`, 20000);
  await new Promise((r) => setTimeout(r, 1500));
  const liveBadges = await evaluate(lv, `(() => {
    const state = (el) => { for (; el; el = el.parentElement) { const cs = getComputedStyle(el); if (cs.display === 'none') return 'youtube'; if (cs.opacity === '0') return 'us'; } return 'shown'; };
    const all = [...document.querySelectorAll('ytd-thumbnail-overlay-time-status-renderer badge-shape, yt-thumbnail-badge-view-model badge-shape')]
      .map(b => ({ text: b.textContent.replace(/\\s+/g, ' ').trim(), state: state(b) })).filter(b => b.text && b.state !== 'youtube');
    return { live: all.filter(b => !/\\d/.test(b.text)), timed: all.filter(b => /\\d/.test(b.text)) };
  })()`);
  check('stream thumbnails keep their LIVE badge', liveBadges.live.length > 0 && liveBadges.live.every((b) => b.state === 'shown'),
    `${liveBadges.live.filter((b) => b.state === 'shown').length}/${liveBadges.live.length} shown: ${[...new Set(liveBadges.live.map((b) => b.text))].join(', ')}`);
  check('…while badges with numbers stay hidden', liveBadges.timed.every((b) => b.state === 'us'),
    JSON.stringify(liveBadges.timed.filter((b) => b.state !== 'us').slice(0, 3)) + ` (${liveBadges.timed.length} with numbers)`);
  if (process.env.SHOTS) writeFileSync(join(process.env.SHOTS, 'live-streams.png'), await browser.screenshot(lv));

  // The popup on a real watch page: the video's thumbnail and the creator's picture load.
  const pop = await open(`chrome-extension://${extId}/src/ui/popup.html`);
  await waitFor(pop, `!!document.querySelector('#levels input:checked')`);
  const popPics = await evaluate(pop, `chrome.tabs.query({ url: '*://www.youtube.com/watch*' }).then(async ([t]) => {
    if (!t) return null;
    tabId = t.id; tabSite = 'youtube';
    await refreshState();
    settle();
    for (let i = 0; i < 40 && (document.getElementById('video-thumb').hidden || document.getElementById('channel-avatar').hidden); i++) await new Promise((r) => setTimeout(r, 100));
    const img = (id) => { const e = document.getElementById(id); return { src: e.dataset.src, shown: !e.hidden && e.naturalWidth > 0, complete: e.complete, w: e.naturalWidth }; };
    return { thumb: img('video-thumb'), avatar: img('channel-avatar'), channel: document.getElementById('channel-name').textContent };
  })`);
  check('popup: the video thumbnail shows', popPics && popPics.thumb.shown && /^https:\/\/i\.ytimg\.com\/vi\//.test(popPics.thumb.src), JSON.stringify(popPics && popPics.thumb));
  check('popup: the creator picture shows', popPics && popPics.avatar.shown && /^https:\/\//.test(popPics.avatar.src), JSON.stringify(popPics));
  if (process.env.SHOTS) {
    const size = await evaluate(pop, `(() => { const r = document.body.getBoundingClientRect(); return { w: Math.ceil(r.width), h: Math.ceil(r.height) }; })()`);
    writeFileSync(join(process.env.SHOTS, 'live-popup.png'), await browser.screenshot(pop, { width: size.w, height: size.h }));
  }

  // Pages with many videos: the popup lists the channels on screen, with pictures, and
  // follows the page as it scrolls.
  const search = await open('https://www.youtube.com/results?search_query=documentary');
  await waitFor(search, `document.querySelectorAll('ytd-video-renderer, yt-lockup-view-model').length > 4`, 20000);
  // Search sometimes opens with a tall block above the first result (Dec 2026), so bring a
  // result on screen as you would by scrolling.
  await evaluate(search, `document.querySelector('ytd-video-renderer, yt-lockup-view-model').scrollIntoView({ block: 'start' })`);
  await new Promise((r) => setTimeout(r, 1500));
  const listed = (url) => evaluate(pop, `chrome.tabs.query({ url: '${url}' }).then(async ([t]) => {
    if (!t) return null;
    tabId = t.id; tabSite = 'youtube';
    await refreshState();
    connectChannels();
    for (let i = 0; i < 40 && [...document.querySelectorAll('#channel-list img')].every(i => i.hidden); i++) await new Promise((r) => setTimeout(r, 100));
    return { card: !document.getElementById('channels-card').hidden, video: !document.getElementById('video-card').hidden,
      rows: [...document.querySelectorAll('#channel-list .ch-row')].map(li => ({ name: li.querySelector('.ch-name').textContent, title: li.querySelector('.ch-name').title, pic: !li.querySelector('img').hidden })) };
  })`);
  const found = await listed('https://www.youtube.com/results?search_query=documentary*');
  check('channels on screen: search results list their channels', found && found.card && !found.video && found.rows.length >= 1 && found.rows.every((r) => r.name.trim()),
    JSON.stringify(found && found.rows.slice(0, 4)));
  check('channels on screen: with handles and pictures', found && found.rows.filter((r) => r.title.includes(' · @')).length >= found.rows.length / 2 && found.rows.filter((r) => r.pic).length >= found.rows.length / 2,
    JSON.stringify(found && found.rows.map((r) => [r.title, r.pic])));
  const before = await evaluate(pop, `[...document.querySelectorAll('#channel-list .ch-name')].map(e => e.textContent).join('|')`);
  await evaluate(search, `window.scrollBy(0, window.innerHeight * 3)`);
  check('channels on screen: scrolling the page changes the list', await waitFor(pop, `[...document.querySelectorAll('#channel-list .ch-name')].map(e => e.textContent).join('|') !== ${JSON.stringify(before)}`, 8000),
    await evaluate(pop, `[...document.querySelectorAll('#channel-list .ch-name')].map(e => e.textContent).join('|')`));
  if (process.env.SHOTS) writeFileSync(join(process.env.SHOTS, 'live-popup-channels.png'), await browser.screenshot(pop, { width: 620, height: 520 }));
  const own = await listed('https://www.youtube.com/channel/*');
  check('channels on screen: a channel page lists that channel first, by name', own && own.rows.length >= 1 && own.rows[0].name && !own.rows[0].name.startsWith('UC'), JSON.stringify(own && own.rows.slice(0, 3)));

  const extErrors = browser.errors.filter((e) => /chrome-extension:/.test(e.text + e.url));
  check('no extension errors', extErrors.length === 0, extErrors.map((e) => e.text).join(' | '));
  exitCode = results.every((r) => r.ok) ? 0 : 1;
} catch (e) {
  check('harness', false, e.stack || String(e));
} finally {
  for (const r of results) console.log(`${r.ok ? '✓' : '✗'} ${r.name}${r.detail ? `  (${r.detail})` : ''}`);
  browser.close();
  setTimeout(() => process.exit(exitCode), 400);
}
