/*
 * Live check against real netflix.com (needs network), in two parts:
 *
 *   1. Signed out, a title's public page (/title/<id>) is real Netflix: episode runtimes and
 *      trailer lengths. This is the part that tells you a selector went stale.
 *   2. The player and the signed-in browse pages need an account (and the player DRM), so
 *      dev/mock-netflix.html is served in their place at the real addresses: the extension
 *      and its page-world bridge load exactly as on Netflix. It checks our logic against
 *      Netflix's markup as we know it, not Netflix itself.
 *
 *   npm run smoke:netflix
 *   SHOTS=/tmp/shots npm run smoke:netflix     # also saves screenshots
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './cdp.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SERIES = 'https://www.netflix.com/title/80057281'; // Stranger Things
const FILM = 'https://www.netflix.com/title/81161626'; // Red Notice
const MOCK = readFileSync(join(ROOT, 'dev/mock-netflix.html'), 'utf8');

const browser = await launch();
const { open, evaluate, waitFor, send } = browser;
const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: !!ok, detail });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Evaluates once nothing is sliding open.
const settled = async (s, expr) => (await waitFor(s, `!document.querySelector('[data-obf-revealing]')`, 4000), evaluate(s, expr));
const shot = async (s, name, opts) => process.env.SHOTS && writeFileSync(join(process.env.SHOTS, name), await browser.screenshot(s, opts));
let exitCode = 1;

// Serve the mock at Netflix's signed-in addresses; everything else goes to Netflix.
await send('Fetch.enable', { patterns: [{ urlPattern: 'https://www.netflix.com/watch/*' }, { urlPattern: 'https://www.netflix.com/browse*' }] });
browser.on('Fetch.requestPaused', ({ requestId, resourceType }) => {
  if (resourceType !== 'Document') return send('Fetch.continueRequest', { requestId }).catch(() => {});
  send('Fetch.fulfillRequest', {
    requestId, responseCode: 200,
    responseHeaders: [{ name: 'content-type', value: 'text/html; charset=utf-8' }],
    body: Buffer.from(MOCK).toString('base64'),
  }).catch(() => {});
});

// Is an element seen? (no ancestor at opacity 0, visibility hidden or display none)
const SHOWN = `const shown = (el) => { if (!el) return false; for (let e = el; e; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.opacity === '0' || cs.visibility === 'hidden' || cs.display === 'none') return false; } return el.getClientRects().length > 0; };`;
// Runtimes on a title's public page: Netflix's own (episode badges, trailer lengths) and ours.
const RUNTIMES = `(() => { ${SHOWN}
  const runtime = /^(\\d+\\s*h\\s*)?\\d+\\s*m(\\s*\\d+\\s*s)?$|^\\d+\\s*h$/;
  const leaves = [...document.querySelectorAll('[data-uia="episode-card"] *, [data-uia="video-card-container"] *')]
    .filter((e) => !e.children.length && !e.closest('.obf-nf-badge') && runtime.test(e.textContent.trim()));
  const ep = leaves.filter((e) => e.closest('[data-uia="episode-card"]'));
  const tr = leaves.filter((e) => e.closest('[data-uia="video-card-container"]'));
  const ours = [...document.querySelectorAll('.obf-nf-badge')];
  const items = [...document.querySelectorAll('[data-obf-item]')];
  return {
    episodes: ep.length, episodesShown: ep.filter(shown).map((e) => e.textContent.trim()).slice(0, 4),
    trailers: tr.length, trailersShown: tr.filter(shown).map((e) => e.textContent.trim()).slice(0, 4),
    ours: ours.length, oursShown: ours.filter(shown).length,
    labels: [...new Set(ours.filter(shown).map((b) => b.querySelector('[data-label]')?.getAttribute('data-label')))].slice(0, 6),
    items: items.length, reveal: items.filter((e) => e.dataset.obfItem === 'reveal').length,
    keys: items.map((e) => e.dataset.obfKey.replace(/^\\d+\\|/, '').replace(/\\|$/, '')),
    // Cards whose runtime shows when it shouldn't, or is hidden when it should show.
    wrong: items.filter((item) => { const r = leaves.find((l) => item.contains(l)); return r && shown(r) !== (item.dataset.obfItem === 'reveal'); }).length,
    wholeCard: [...document.querySelectorAll('[data-obf-dur]')].some((e) => e.querySelector('img, video')),
  };
})()`;

// A series' size: its season count, the seasons the picker lists, and how many episodes show.
// (After any slide-open animation: mid-way an episode is at opacity 0.)
const SERIES_STATE = `(() => { ${SHOWN}
  const masked = document.querySelector('[data-uia="metadata"] [data-obf-ser-count]');
  const opts = [...document.querySelectorAll('[data-uia="season-selector"] option:not(.obf-picker-note)')];
  const pick = document.querySelector('[data-uia="season-selector"] option.obf-picker-note');
  const eps = [...document.querySelectorAll('[data-uia="episode-card"]')];
  const note = document.querySelector('.obf-series-note');
  return {
    facts: [...document.querySelectorAll('[data-uia="metadata"] li')].map((li) => li.getAttribute('data-obf-ser-count') ?? li.textContent.trim()),
    drawn: masked ? getComputedStyle(masked, '::after').content : null,
    // Netflix's dot before it (its ::before) keeps its size.
    dot: masked ? [getComputedStyle(masked, '::before').fontSize, getComputedStyle(masked.previousElementSibling || masked, '::before').fontSize] : null,
    seasons: opts.length, seasonsListed: opts.filter((o) => getComputedStyle(o).display !== 'none').length,
    // The picker's last entry: "Later seasons (if any) hidden by Obfuscator", not pickable.
    pickerNote: pick ? (pick.disabled && pick === pick.parentElement.lastElementChild && pick.textContent) : null,
    episodes: eps.length, episodesShown: eps.filter(shown).length,
    note: note && shown(note) ? [...note.querySelectorAll('button')].map((b) => b.dataset.more) : null,
  };
})()`;

try {
  const extId = await browser.loadExtension(ROOT);
  const opt = await open(`chrome-extension://${extId}/src/ui/options.html`);
  await waitFor(opt, `!!(window.Obf && Obf.settings)`);
  // Netflix's settings: a level, plus anything else, written the way the settings page does.
  const setNetflix = (level, extra = {}) => evaluate(opt, `Obf.settings.load().then(raw => {
    let s = Obf.settings.forSite(raw, 'netflix');
    ${level ? `s = Obf.presets.apply(s, '${level}');` : ''}
    for (const [k, v] of Object.entries(${JSON.stringify(extra)})) s = Obf.settings.setPath(s, k, v);
    return Obf.settings.save(Obf.settings.commitSite(raw, 'netflix', s));
  })`);

  // ---------- 1. Real Netflix, signed out: a series' public page ----------
  const t = await open(SERIES);
  await waitFor(t, `document.querySelectorAll('[data-uia="episode-card"][data-obf-item]').length > 2`, 25000);
  await sleep(1000);
  let r = await evaluate(t, RUNTIMES);
  check('series page: episode runtimes found and hidden (default level)', r.episodes > 2 && r.episodesShown.length === 0, JSON.stringify(r));
  check('series page: trailer lengths hidden too (video type hiding starts off)', r.trailers > 0 && r.trailersShown.length === 0, JSON.stringify(r));
  await setNetflix(null, { 'rules.mode': 'auto' });
  await waitFor(t, `(() => { const r = ${RUNTIMES}; return r.trailersShown.length > 0; })()`, 5000);
  r = await evaluate(t, RUNTIMES);
  check('series page: with video type hiding on, trailers show their length, episodes stay hidden', r.trailers > 0 && r.trailersShown.length > 0 && r.episodesShown.length === 0, JSON.stringify(r));
  await setNetflix(null, { 'rules.mode': 'always' });
  await waitFor(t, `(() => { const r = ${RUNTIMES}; return r.trailersShown.length === 0; })()`, 5000);
  r = await evaluate(t, RUNTIMES);
  check('series page: only the badge is marked, never the whole card', !r.wholeCard);
  const icons = await evaluate(t, `(() => { ${SHOWN} const all = [...document.querySelectorAll('[data-uia="video-card-container"] svg')]; return { all: all.length, shown: all.filter(shown).length }; })()`);
  check("series page: a trailer's play icon stays (only its length is hidden)", icons.all > 0 && icons.shown === icons.all, JSON.stringify(icons));
  check('series page: episodes read with the show\'s name', r.keys.includes('Stranger Things · 1. Chapter One: The Vanishing of Will Byers'), JSON.stringify(r.keys.slice(0, 12)));
  await shot(t, 'nf-title-default.png', { fullPage: true });

  // The series' size: "? Seasons", the picker stops at the season shown, one episode listed.
  let ss = await settled(t, SERIES_STATE);
  check('series page: "5 Seasons" reads "? Seasons"', ss.facts.includes('? Seasons') && !ss.facts.some((f) => /^\d+ Seasons?$/.test(f)) && /\? Seasons/.test(ss.drawn || '') && ss.dot[0] === ss.dot[1], JSON.stringify(ss));
  check('series page: the season picker lists no season after the one shown, and ends by saying so', ss.seasons > 1 && ss.seasonsListed === 1 && /^Later seasons \(if any\) hidden by Obfuscator$/.test(ss.pickerNote || ''), JSON.stringify(ss));
  check('series page: only the next episode is listed (default), with the note', ss.episodes > 2 && ss.episodesShown === 1 && ss.note && ss.note.join() === 'episodes,seasons', JSON.stringify(ss));
  await evaluate(t, `document.querySelector('.obf-series-note [data-more="episodes"]').click()`);
  await waitFor(t, `document.querySelectorAll('[data-uia="episode-card"]:not([data-obf-ser-later])').length === 4`, 4000);
  await evaluate(t, `document.querySelector('.obf-series-note [data-more="seasons"]').click()`);
  await sleep(400);
  ss = await settled(t, SERIES_STATE);
  check('series page: "Show the next 3" and "Show the next season" list more', ss.episodesShown === 4 && ss.seasonsListed === 2, JSON.stringify(ss));
  await shot(t, 'nf-title-series.png', { fullPage: true });

  await setNetflix('vague');
  await waitFor(t, `[...document.querySelectorAll('.obf-nf-badge')].some((b) => getComputedStyle(b).visibility === 'visible')`, 8000);
  r = await evaluate(t, RUNTIMES);
  check('Vague: words in place of runtimes', r.oursShown > 2 && r.episodesShown.length === 0 && r.labels.every((l) => /^[A-Za-z ]+$/.test(l)), JSON.stringify(r));
  await shot(t, 'nf-title-vague.png');
  await setNetflix('peek');
  await waitFor(t, `[...document.querySelectorAll('.obf-nf-face')].some((f) => /~/.test(f.dataset.label || ''))`, 8000);
  r = await evaluate(t, RUNTIMES);
  const exact = await evaluate(t, `[...document.querySelectorAll('[data-uia="episode-card"] [data-obf-secs]')].map((e) => +e.dataset.obfSecs).slice(0, 4)`);
  ss = await settled(t, SERIES_STATE);
  check('Rounding: the season count, every season and every episode show', ss.facts.some((f) => /^\d+ Seasons?$/.test(f)) && ss.seasonsListed === ss.seasons && ss.episodesShown === ss.episodes && !ss.note && ss.pickerNote == null, JSON.stringify(ss));
  check('Rounding: rounded runtimes, from the real ones', r.oursShown > 2 && r.labels.some((l) => /~\s*\d/.test(l)) && r.episodesShown.length === 0 && exact.every((s) => s > 60), JSON.stringify({ labels: r.labels, exact }));

  // Hover-to-reveal: the real runtime of the card under the pointer.
  await setNetflix('vague', { 'leaks.hoverToReveal': true });
  await sleep(800);
  // Netflix scrolls smoothly: wait for the card to stop moving before pointing at it.
  await evaluate(t, `document.querySelector('[data-uia="episode-card"]').scrollIntoView({ block: 'center', behavior: 'instant' })`);
  await sleep(600);
  const card = await evaluate(t, `(() => { const r = document.querySelector('[data-uia="episode-card"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: card.x, y: card.y }, t);
  await sleep(400);
  const hovered = await evaluate(t, `(() => { ${SHOWN} const c = document.querySelector('[data-uia="episode-card"]'); return { real: shown(c.querySelector('[data-obf-dur]')), ours: shown(c.querySelector('.obf-nf-badge')) }; })()`);
  check('hover-to-reveal: the real runtime shows on the card under the pointer', hovered.real && !hovered.ours, JSON.stringify(hovered));
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 }, t);

  // Auto mode: trailers (an ignore keyword) show their length, episodes stay hidden.
  await setNetflix('vague', { 'rules.mode': 'auto', 'leaks.hoverToReveal': false });
  await waitFor(t, `document.querySelectorAll('[data-uia="video-card-container"][data-obf-item="reveal"]').length > 0`, 8000);
  await sleep(500);
  r = await evaluate(t, RUNTIMES);
  check('auto rules: trailers show their length, episodes stay hidden', r.reveal > 0 && r.trailersShown.length > 0 && r.episodesShown.length === 0 && r.wrong === 0, JSON.stringify(r));
  await setNetflix('vague', { 'rules.mode': 'always' });

  // Another season: Netflix swaps the episode cards in place.
  const seasons = await evaluate(t, `document.querySelectorAll('[data-uia="season-selector"] option:not(.obf-picker-note)').length`);
  if (seasons > 1) {
    const first = await evaluate(t, `document.querySelector('[data-uia="episode-title"]').textContent`);
    // Netflix's select listens for a plain change; try another season if one doesn't load.
    let swapped = false;
    for (let i = 1; i < Math.min(seasons, 4) && !swapped; i++) {
      await evaluate(t, `(() => { const s = document.querySelector('[data-uia="season-selector"] select'); s.value = s.options[${i}].value; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      swapped = await waitFor(t, `document.querySelector('[data-uia="episode-title"]').textContent !== ${JSON.stringify(first)}`, 6000);
    }
    await sleep(800);
    r = await evaluate(t, RUNTIMES);
    check('another season: its runtimes are hidden as well', swapped && r.episodes > 2 && r.episodesShown.length === 0, JSON.stringify({ swapped, ...r }));
  }

  // Site off: Netflix as it is.
  await evaluate(opt, `Obf.settings.load().then(raw => Obf.settings.save({ ...raw, sites: { ...raw.sites, netflix: false } }))`);
  await waitFor(t, `!document.documentElement.classList.contains('obf-on')`, 6000);
  await sleep(500);
  r = await evaluate(t, RUNTIMES);
  check('site off: runtimes shown, no stand-ins', r.episodesShown.length > 2 && r.oursShown === 0, JSON.stringify(r));
  await evaluate(opt, `Obf.settings.load().then(raw => Obf.settings.save({ ...raw, sites: { ...raw.sites, netflix: true } }))`);

  // A film's page: trailers only (Netflix shows no film runtime signed out).
  const f = await open(FILM);
  await waitFor(f, `document.querySelectorAll('[data-uia="video-card-container"][data-obf-item]').length > 0`, 25000);
  await sleep(800);
  r = await evaluate(f, RUNTIMES);
  check('film page: trailer lengths hidden', r.trailers > 0 && r.trailersShown.length === 0, JSON.stringify(r));

  // ---------- 2. Mocked signed-in pages: the player ----------
  await setNetflix('vague');
  const w = await open('https://www.netflix.com/watch/81161626?trackId=1');
  check('player: protected', await waitFor(w, `document.documentElement.classList.contains('obf-protect') && !document.documentElement.classList.contains('obf-pending')`, 10000));
  await evaluate(w, `(async () => { const v = document.querySelector('video'); for (let i = 0; i < 50 && !(v.duration > 0); i++) await new Promise(r => setTimeout(r, 100)); })()`);
  check('player: skip buttons + bar toggle next to Netflix\'s ±10s', await waitFor(w, `!!document.querySelector('[data-uia="control-forward10"]').parentElement.nextElementSibling?.matches('.obf-skip-group') && !!document.querySelector('.obf-bar-toggle')`, 6000),
    await evaluate(w, `document.querySelector('.obf-skip-group')?.parentElement?.className || 'no buttons'`));
  let p = await evaluate(w, `(() => { ${SHOWN} return {
    remaining: shown(document.querySelector('[data-uia="controls-time-remaining"]')),
    timeline: shown(document.querySelector('[data-uia="timeline-bar"]')),
    clock: document.querySelector('.obf-time-info')?.textContent, clockAfter: !!document.querySelector('.obf-time-info')?.previousElementSibling?.querySelector('[data-uia="controls-time-remaining"]'), clockIn: (() => { const r = document.querySelector('.obf-time-info')?.getBoundingClientRect(), pr = document.querySelector('.watch-video').getBoundingClientRect(); return !!r && r.width > 20 && r.left >= pr.left && r.right <= pr.right && r.right <= innerWidth; })(),
  }; })()`);
  check('player: time remaining hidden', !p.remaining, JSON.stringify(p));
  check('player: timeline hidden (bar off by default)', !p.timeline, JSON.stringify(p));
  check('player: our clock in words after it, inside the player', p.clockAfter && p.clockIn && /[a-z]/i.test(p.clock || '') && !/\d:\d/.test(p.clock || '') && !/^ \//.test(p.clock || ''), JSON.stringify(p));

  // Skips go through Netflix's player API, never video.currentTime.
  await evaluate(w, `document.querySelector('video').play().catch(() => {})`);
  await evaluate(w, `[...document.querySelectorAll('.obf-skip')].find(b => b.getAttribute('aria-label') === 'Forward 10 seconds').click()`);
  const sk = await evaluate(w, `new Promise(r => setTimeout(() => r({ seeks: window.seeks, now: document.querySelector('video').currentTime, preview: window.previewSeeks || 0 }), 500))`);
  check('player: forward skip seeks through Netflix\'s player (the "watch-" session)', sk.seeks.length === 1 && sk.seeks[0] >= 9000 && sk.preview === 0 && sk.now >= 9, JSON.stringify(sk));

  // The bar: in the timeline's place, padded, and clicks seek through the API.
  await evaluate(w, `document.querySelector('.obf-bar-toggle').click()`);
  check('bar: toggle puts our track in the timeline', await waitFor(w, `!!document.querySelector('[data-uia="timeline"] > .obf-track')`, 6000));
  p = await evaluate(w, `(() => { ${SHOWN} return { track: shown(document.querySelector('.obf-track')), netflix: shown(document.querySelector('[data-uia="timeline-bar"]')) }; })()`);
  check("bar: ours shows, Netflix's stays hidden under it", p.track && !p.netflix, JSON.stringify(p));
  await evaluate(w, `window.seeks.length = 0; new Promise((r) => { const v = document.querySelector('video'); v.addEventListener('seeked', r, { once: true }); v.currentTime = 150; })`);
  await sleep(200);
  const fill = await evaluate(w, `parseFloat(document.querySelector('.obf-track-fill').style.width)`);
  check('bar: padded (half way is drawn well short of half)', fill > 15 && fill < 45, `fill=${fill.toFixed(1)}% (real 50%)`);
  const box = await evaluate(w, `(() => { const t = document.querySelector('.obf-track'); const r = t.getBoundingClientRect(); const f = t.querySelector('.obf-track-fill').getBoundingClientRect().width; return { x: r.left + f * 0.5, y: r.top + r.height / 2 }; })()`);
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
    await send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 }, w);
  const click = await evaluate(w, `new Promise(r => setTimeout(() => r({ seeks: window.seeks.slice(), now: document.querySelector('video').currentTime, trickplay: window.trickplayShown || 0, timeline: window.timelineClicks || 0 }), 400))`);
  check('bar: a click seeks back through the API, Netflix\'s timeline never sees it', click.seeks.length === 1 && Math.abs(click.seeks[0] / 1000 - 75) < 15 && click.trickplay === 0 && click.timeline === 0, JSON.stringify(click));
  await shot(w, 'nf-player.png');

  // Netflix takes its controls away while you watch and builds new ones: ours come back with them.
  await evaluate(w, `hideControls()`);
  await sleep(300);
  await evaluate(w, `showControls()`);
  check('controls rebuilt: track, buttons and clock come back', await waitFor(w, `!!document.querySelector('[data-uia="timeline"] > .obf-track') && !!document.querySelector('[data-uia="control-forward10"]').parentElement.nextElementSibling?.matches('.obf-skip-group') && !!document.querySelector('[data-uia="controls-time-remaining"]')?.parentElement.nextElementSibling?.matches('.obf-time-info')`, 6000));

  // The popup reads the title from the player, and keeps it while the controls are away.
  await evaluate(w, `hideControls()`);
  const pop = await open(`chrome-extension://${extId}/src/ui/popup.html`);
  await waitFor(pop, `!!document.querySelector('#levels input:checked')`);
  const popState = await evaluate(pop, `chrome.tabs.query({ url: '*://www.netflix.com/watch/*' }).then(async ([t]) => {
    if (!t) return null;
    tabId = t.id; tabSite = 'netflix';
    await refreshState();
    const state = await chrome.tabs.sendMessage(t.id, { type: 'obf:state' });
    return { meta: state.meta, rule: state.decision && state.decision.rule, theme: document.documentElement.dataset.theme };
  })`);
  check('popup: the title, kept while the controls are away', popState && popState.meta && popState.meta.title === 'Stranger Things · E3 · Chapter Three: Holly, Jolly' && popState.rule !== 'pending', JSON.stringify(popState));
  check('popup: Netflix colours', popState && popState.theme === 'netflix', popState && popState.theme);
  await evaluate(w, `showControls()`);

  // Rounding: a rounded total from the real length (300 s → "~5 min").
  await setNetflix('peek');
  check('clock: rounded total (Rounding)', await waitFor(w, `/~\\s*5\\s*min/.test(document.querySelector('.obf-time-info')?.textContent || '')`, 6000), await evaluate(w, `document.querySelector('.obf-time-info')?.textContent`));
  await setNetflix('vague');

  // Auto mode: a trailer plays with Netflix's own clock; a story stays hidden.
  await setNetflix('vague', { 'rules.mode': 'auto' });
  const tr = await open('https://www.netflix.com/watch/81000001?title=' + encodeURIComponent('Stranger Things 5: Official Trailer'));
  await waitFor(tr, `!document.documentElement.classList.contains('obf-pending')`, 8000);
  await sleep(600);
  p = await evaluate(tr, `(() => { ${SHOWN} return { protect: document.documentElement.classList.contains('obf-protect'), remaining: shown(document.querySelector('[data-uia="controls-time-remaining"]')), buttons: !!document.querySelector('.obf-skip-group') }; })()`);
  check('auto rules: a trailer keeps Netflix\'s clock and bar', !p.protect && p.remaining && !p.buttons, JSON.stringify(p));
  await setNetflix('vague', { 'rules.mode': 'always' });

  // No player API (Netflix changed it): no bar or buttons that couldn't seek; the timeline stays hidden.
  await setNetflix('vague', { 'player.showBar': true });
  const n = await open('https://www.netflix.com/watch/81161627?noapi');
  await waitFor(n, `document.documentElement.classList.contains('obf-protect')`, 8000);
  await sleep(2500); // the bridge looks once a second
  p = await evaluate(n, `(() => { ${SHOWN} return { track: !!document.querySelector('.obf-track'), buttons: !!document.querySelector('.obf-skip-group'), timeline: shown(document.querySelector('[data-uia="timeline-bar"]')), remaining: shown(document.querySelector('[data-uia="controls-time-remaining"]')), clock: !!document.querySelector('.obf-time-info:not([hidden])'), cls: document.documentElement.className }; })()`);
  check('no player API: no bar or skip buttons, timeline and time remaining hidden, clock still there', !p.track && !p.buttons && !p.timeline && !p.remaining && p.clock, JSON.stringify(p));
  await setNetflix('vague', { 'player.showBar': false });

  // ---------- 2. Mocked signed-in pages: browse, hover card, details modal ----------
  const b = await open('https://www.netflix.com/browse?jbv=80057281');
  await waitFor(b, `document.querySelectorAll('[data-obf-item]').length >= 5`, 8000);
  await sleep(500);
  const browse = () => evaluate(b, `(() => { ${SHOWN} const s = (id) => shown(document.getElementById(id)); return {
    miniRuntime: s('mini-duration'), watchedOf: s('mini-summary'), seasons: s('modal-seasons'), ep1: s('ep1-duration'), ep2: s('ep2-duration'), trailer: s('trailer-duration'),
    progress: [...document.querySelectorAll('.progress-bar')].filter(shown).length,
    ours: [...document.querySelectorAll('.obf-nf-badge')].filter(shown).map(b => (b.matches('[data-label]') ? b : b.querySelector('[data-label]'))?.dataset.label),
    keys: [...document.querySelectorAll('[data-obf-key]')].map(e => e.dataset.obfKey.replace(/^\\d+\\|/, '').replace(/\\|$/, '')),
  }; })()`);
  let br = await browse();
  check('browse: runtimes hidden (hover card, episodes, trailer), "34 of 118m" too', !br.miniRuntime && !br.watchedOf && !br.ep1 && !br.ep2 && !br.trailer, JSON.stringify(br));
  // The series' size in the details modal (Netflix's dropdown, episodes you've started).
  const MODAL = `(() => { ${SHOWN} const s = (id) => shown(document.getElementById(id));
    const note = document.querySelector('#episode-list + .obf-series-note');
    return {
      count: document.getElementById('modal-seasons').getAttribute('data-obf-ser-count'), runtime: !!document.getElementById('modal-seasons').dataset.obfDur,
      seasons: [1, 2, 3, 4, 5].filter((i) => s('season-' + i)).join(''), epCount: s('season-1-count'),
      menu: document.getElementById('season-1').textContent.trim(), season3: document.getElementById('season-3').getAttribute('data-obf-ser-count'),
      episodes: [...Array(14).keys()].map((i) => i + 1).filter((i) => s('ep' + i)).join(),
      drawn: document.querySelectorAll('#episode-list .episode-item').length, arrow: s('expander'),
      expanded: document.getElementById('expander')?.classList.contains('expanded'),
      note: note && shown(note) ? [...note.querySelectorAll('button')].map((b) => b.dataset.more).join() : null,
      pickNote: (() => { const n = document.querySelector('#season-menu > .obf-picker-note'); return n && n === n.parentElement.lastElementChild ? n.textContent : null; })(),
    }; })()`;
  let md = await settled(b, MODAL);
  check('modal: "5 Seasons" reads "? Seasons" (and isn\'t a runtime)', md.count === '? Seasons' && !md.runtime, JSON.stringify(md));
  check('modal: the dropdown lists season 1 only, without "(8 Episodes)", and ends by saying so', md.seasons === '1' && !md.epCount && /^Later seasons \(if any\) hidden by ObfuscatorShow the next season$/.test(md.pickNote || ''), JSON.stringify(md));
  check('modal: episodes run to the one you\'re on (ep 2, part watched) + 3', md.episodes === '1,2,3,4,5' && md.note === 'episodes,seasons', JSON.stringify(md));
  await setNetflix('blackout');
  await waitFor(b, `!document.getElementById('ep3').checkVisibility()`, 6000);
  md = await settled(b, MODAL);
  check('Blackout: episodes stop at the one you\'re on', md.episodes === '1,2', JSON.stringify(md));
  check('modal: Netflix\'s "more episodes" arrow is hidden while the first 10 are cut short', md.drawn === 10 && !md.arrow, JSON.stringify(md));
  await evaluate(b, `document.querySelector('#episode-list + .obf-series-note [data-more="episodes"]').click()`);
  await evaluate(b, `document.querySelector('#episode-list + .obf-series-note [data-more="seasons"]').click()`);
  await sleep(400);
  md = await settled(b, MODAL);
  check('modal: "Show the next 3" and "Show the next season" list more', md.episodes === '1,2,3,4,5' && md.seasons === '12', JSON.stringify(md));
  await setNetflix('vague');
  await waitFor(b, `document.getElementById('ep8')?.checkVisibility()`, 6000);
  md = await settled(b, MODAL);
  check('Vague (+3 shown): up to episode 8 of the 10 drawn, arrow still hidden', md.episodes === '1,2,3,4,5,6,7,8' && !md.arrow, JSON.stringify(md));
  // Past the 10 Netflix draws: our button opens its full list, the new ones slide in.
  await evaluate(b, `window.__anim = 0; new MutationObserver((ms) => { for (const m of ms) if (m.target.hasAttribute?.('data-obf-revealing')) window.__anim++; }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-obf-revealing'] }); document.querySelector('#episode-list + .obf-series-note [data-more="episodes"]').click()`);
  await waitFor(b, `document.getElementById('ep11')?.checkVisibility()`, 6000);
  await sleep(700);
  md = await settled(b, MODAL);
  const anim = await evaluate(b, `({ anim: window.__anim, clicks: window.expandClicks || 0, left: document.querySelectorAll('[data-obf-revealing]').length })`);
  check('modal: "Show the next 3" past episode 10 opens Netflix\'s full list and stops at 11', md.expanded && md.drawn === 14 && md.episodes === '1,2,3,4,5,6,7,8,9,10,11' && anim.clicks === 1, JSON.stringify({ md, anim }));
  check('modal: the newly listed episodes slide open (and finish)', anim.anim >= 3 && anim.left === 0, JSON.stringify(anim));
  check('modal: with the list open, its arrow (now "collapse") shows', md.arrow, JSON.stringify(md));
  check('browse: watched bars hidden (Vague)', br.progress === 0, JSON.stringify(br));
  check('browse: stand-ins in words (Vague)', br.ours.length >= 3 && br.ours.every((l) => /^[A-Za-z ]+$/.test(l)), JSON.stringify(br.ours));
  check('browse: modal episodes read with the show\'s name', br.keys.includes('Stranger Things · Chapter One: The Vanishing of Will Byers') && br.keys.includes('Red Notice'), JSON.stringify(br.keys));
  await setNetflix('vague', { 'rules.mode': 'auto' });
  await waitFor(b, `document.getElementById('trailer').dataset.obfItem === 'reveal'`, 6000);
  await sleep(300);
  br = await browse();
  check('auto rules: the trailer in a series\' modal shows its length, the episodes don\'t', br.trailer && !br.ep1 && !br.ep2, JSON.stringify(br));
  await setNetflix('vague', { 'rules.mode': 'always' });
  await setNetflix('peek');
  await sleep(600);
  br = await browse();
  check('Rounding: watched bars shown (Rounding leaves them)', br.progress > 0, JSON.stringify(br));
  md = await settled(b, MODAL);
  check('Rounding: the modal shows "5 Seasons", every season and episode', md.count == null && md.seasons === '12345' && md.episodes === [...Array(md.drawn).keys()].map((i) => i + 1).join() && md.arrow && !md.note && !md.pickNote && /\(8 Episodes\)/.test(md.menu), JSON.stringify(md));
  await shot(b, 'nf-browse.png');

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
