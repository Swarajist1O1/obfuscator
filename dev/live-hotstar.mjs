/*
 * Live check against real hotstar.com (JioHotstar; needs network, from India), signed out:
 *
 *   1. A show with seasons: episode runtimes, "3 Seasons", the season tabs (opened on the
 *      first season, not the latest), the episode list cut short.
 *   2. A daily show (newest episode first): runtimes hidden, the list left whole.
 *   3. A film's page and the Movies page: runtimes in the hero and in a poster's hover box.
 *   4. The player, on a long clip anyone can watch: our clock, bar and skip buttons. Episodes
 *      and films need signing in; clips (recaps, trailers) don't, and use the same player.
 *
 * Titles come and go: if one is gone, pick another (CLIP needs a long free clip).
 *
 *   npm run smoke:hotstar
 *   SHOTS=/tmp/shots npm run smoke:hotstar     # also saves screenshots
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './cdp.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SEASONS = 'https://www.hotstar.com/in/shows/criminal-justice/1271316088'; // seasons 2–4 listed, opens on 4
const DAILY = 'https://www.hotstar.com/in/shows/anupama/1260022017'; // thousands of episodes, newest first
const FILM = 'https://www.hotstar.com/in/movies/criminal-justice/1971001265'; // 1h 27m
const MOVIES = 'https://www.hotstar.com/in/movies';
const CLIP = process.env.HOTSTAR_CLIP || 'https://www.hotstar.com/in/clips/rishton-ka-recap-anupama-april/1271413683/watch'; // 3 hours

const browser = await launch({ widevine: true });
const { open, evaluate, waitFor, send } = browser;
const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: !!ok, detail });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const settled = async (s, expr) => (await waitFor(s, `!document.querySelector('[data-obf-revealing]')`, 4000), evaluate(s, expr));
const shot = async (s, name, opts) => process.env.SHOTS && writeFileSync(join(process.env.SHOTS, name), await browser.screenshot(s, opts));
const mouse = (s, x, y, type = 'mouseMoved') => send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 }, s);
let exitCode = 1;

const SHOWN = `const shown = (el) => { if (!el) return false; for (let e = el; e; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.opacity === '0' || cs.visibility === 'hidden' || cs.display === 'none') return false; } return el.getClientRects().length > 0; };`;

// A page: runtimes (JioHotstar's and our stand-ins), the season count and tabs, the episodes.
const PAGE = `(() => { ${SHOWN}
  const isRuntime = (t) => /^\\s*(\\d+h\\s*)?(\\d+m)?\\s*$/.test(t) && /\\d/.test(t);
  const runtimes = [...document.querySelectorAll('body *')].filter((e) => !e.children.length && isRuntime(e.textContent) && !e.closest('.obf-hs-badge'));
  const ours = [...document.querySelectorAll('.obf-hs-badge')];
  const hero = document.querySelector('[data-testid="dt-hero-id"]');
  const counts = hero ? [...hero.querySelectorAll('span')].filter((e) => !e.children.length && /^\\d+ seasons?$/i.test(e.textContent.trim())) : [];
  const count = counts.find(shown) || counts[0];
  const aria = hero ? [...hero.querySelectorAll('[aria-label]')].map((e) => e.getAttribute('aria-label')).find((a) => /Release Year/.test(a)) : null;
  const tabs = [...document.querySelectorAll('[data-testid="scroll-section-Episodes"] button[value^="Season"]')];
  const picked = tabs.find((b) => [...b.classList].some((c) => tabs.filter((o) => o.classList.contains(c)).length === 1));
  const tabNote = document.querySelector('[data-testid="scroll-section-Episodes"] .obf-picker-note');
  const eps = [...document.querySelectorAll('li[data-testid="episode-card"]')];
  const tag = (ep) => [...ep.querySelectorAll('[data-testid="textTag"]')].map((t) => t.textContent.trim()).find((t) => /^S\\d+ E\\d+$/.test(t));
  const note = document.querySelector('.obf-series-note');
  const items = [...document.querySelectorAll('[data-obf-item]')];
  const latest = hero && [...hero.querySelectorAll('*')].find((e) => !e.children.length && /^S\\d+ E\\d+$/.test(e.textContent.trim()));
  return {
    runtimes: runtimes.length, runtimesShown: runtimes.filter(shown).map((e) => e.textContent.trim()),
    ours: ours.length, oursShown: ours.filter(shown).length,
    labels: [...new Set(ours.filter(shown).map((b) => (b.matches('[data-label]') ? b : b.querySelector('[data-label]'))?.getAttribute('data-label')))],
    count: count ? (count.getAttribute('data-obf-ser-count') ?? count.textContent.trim()) : null, countShown: shown(count),
    countDrawn: count && count.hasAttribute('data-obf-ser-count') ? getComputedStyle(count, '::after').content : null,
    aria,
    tabs: tabs.map((b) => b.value), tabsListed: tabs.filter((b) => getComputedStyle(b).display !== 'none').map((b) => b.value), picked: picked ? picked.value : null,
    tabNote: tabNote && shown(tabNote) ? tabNote.textContent : null,
    trays: [...document.querySelectorAll('[data-testid="tray-container-base-wrapper"] h2[title*="Season"]')].map((h) => ({ season: Number(/Season (\\d+)/.exec(h.title)?.[1]), shown: shown(h) })),
    latest: latest ? { text: latest.textContent.trim(), shown: shown(latest) } : null,
    episodes: eps.length, episodesShown: eps.filter(shown).map(tag),
    note: note && shown(note) ? [...note.querySelectorAll('button')].map((b) => b.dataset.more) : null,
    items: items.length, reveal: items.filter((e) => e.dataset.obfItem === 'reveal').length,
    keys: items.map((e) => e.dataset.obfKey.replace(/^\\d+\\|/, '').replace(/\\|$/, '')).slice(0, 8),
    wholeCard: [...document.querySelectorAll('[data-obf-dur]')].some((e) => e.querySelector('img, video')),
  };
})()`;

// The player: JioHotstar's time remaining and seek bar, ours, and the video.
const PLAYER = `(() => { ${SHOWN}
  const root = document.querySelector('[data-testid="player-space-container"]');
  const v = root && root.querySelector('#video-container video');
  const pos = root && root.querySelector('[aria-label="Current position"]');
  const track = document.querySelector('.obf-track');
  const clock = document.querySelector('.obf-time-info');
  const remaining = root && [...root.querySelectorAll('span')].find((e) => !e.children.length && /^\\d+:\\d\\d(:\\d\\d)?$/.test(e.textContent.trim()) && !e.closest('[data-obf-hs-seek]'));
  const html = document.documentElement.classList;
  const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)]; };
  return {
    protect: html.contains('obf-protect'), pending: html.contains('obf-pending'), bar: [...html].filter((c) => c.startsWith('obf-bar-')).join(),
    video: v ? { t: Math.round(v.currentTime * 10) / 10, d: Math.round(v.duration), paused: v.paused, rs: v.readyState } : null,
    title: root && root.querySelector('h1') ? root.querySelector('h1').textContent.trim() : null,
    remaining: remaining ? remaining.textContent.trim() : null, remainingShown: shown(remaining),
    seekShown: shown(pos),
    track: !!track && track.isConnected, trackInBox: !!track && !!track.closest('[data-obf-hs-seek]'), trackShown: shown(track), trackRect: r(track),
    clock: clock && clock.isConnected ? clock.textContent.trim() : null, clockShown: shown(clock), clockRect: r(clock), playerRect: r(root),
    skips: [...document.querySelectorAll('.obf-skip')].filter(shown).map((b) => b.getAttribute('aria-label') || b.title),
  };
})()`;

try {
  const extId = await browser.loadExtension(ROOT);
  const opt = await open(`chrome-extension://${extId}/src/ui/options.html`);
  await waitFor(opt, `!!(window.Obf && Obf.settings)`);
  // JioHotstar's settings: a level, plus anything else, written the way the settings page does.
  const setSite = (level, extra = {}) => evaluate(opt, `Obf.settings.load().then(raw => {
    let s = Obf.settings.forSite(raw, 'hotstar');
    ${level ? `s = Obf.presets.apply(s, '${level}');` : ''}
    for (const [k, v] of Object.entries(${JSON.stringify(extra)})) s = Obf.settings.setPath(s, k, v);
    return Obf.settings.save(Obf.settings.commitSite(raw, 'hotstar', s));
  })`);

  // ---------- 1. A show with seasons ----------
  // "Every video": these checks are about hiding itself, on every card (Auto, the
  // default, shows the length of clips and extras).
  await setSite(null, { 'rules.mode': 'always' });
  const t = await open(SEASONS);
  await waitFor(t, `document.querySelectorAll('li[data-testid="episode-card"][data-obf-item]').length > 2`, 25000);
  await sleep(2500);
  let r = await settled(t, PAGE);
  check('show: episode runtimes found and hidden (default level)', r.runtimes > 4 && r.runtimesShown.length === 0, JSON.stringify(r));
  check('show: only the runtime is marked, never the whole card', !r.wholeCard);
  check("show: episodes read with the show's name", r.keys.some((k) => /^Criminal Justice · /.test(k)), JSON.stringify(r.keys));
  check('show: "3 Seasons" reads "? Seasons", and so does its label', r.count === '? Seasons' && r.countShown && r.countDrawn === '"? Seasons"' && /, \? Seasons,/.test(r.aria || ''), JSON.stringify(r));
  check('show: "Watch Latest Season" without "S4 E1"', r.latest && !r.latest.shown, JSON.stringify(r.latest));
  check('show: opened on the first season, not the latest; later ones unlisted, then the note', r.tabs.length === 3 && r.picked === r.tabs[0] && r.tabsListed.join() === r.tabs[0] &&
    /^Later seasons \(if any\) hidden by ObfuscatorShow the next season$/.test(r.tabNote || ''), JSON.stringify(r));
  check("show: the first season's episodes, cut to episode 1 with the note", /^S2 E1$/.test(r.episodesShown[0] || '') && r.episodesShown.length === 1 && r.note && r.note.join() === 'episodes,seasons', JSON.stringify(r));
  const traysUpTo = (r, n) => r.trays.length > 0 && r.trays.every((x) => x.shown === x.season <= n);
  check('show: rows named after later seasons ("Special Moments from Season 4") hidden', traysUpTo(r, 2), JSON.stringify(r.trays));
  await shot(t, 'hs-show-default.png', { fullPage: true });

  await evaluate(t, `document.querySelector('[data-testid="scroll-section-Episodes"] .obf-picker-note .obf-series-more').click()`);
  await sleep(600);
  r = await settled(t, PAGE);
  check('show: "Show the next season" lists the next tab, and its rows', r.tabsListed.join() === r.tabs.slice(0, 2).join() && traysUpTo(r, 3), JSON.stringify(r));
  await evaluate(t, `document.querySelector('[data-testid="scroll-section-Episodes"] button[value="${r.tabs[1]}"]').click()`);
  await sleep(1500);
  r = await settled(t, PAGE);
  check('show: picking it opens it (and it stays where you put it)', r.picked === r.tabs[1] && /^S3 E1$/.test(r.episodesShown[0] || ''), JSON.stringify(r));

  await setSite('vague', { 'rules.mode': 'always' });
  await sleep(800);
  r = await settled(t, PAGE);
  check('Vague: stand-ins where the runtimes were, and episodes 1–4', r.oursShown > 2 && r.runtimesShown.length === 0 && r.episodesShown.length === 4, JSON.stringify(r));
  await setSite('peek');
  await sleep(800);
  r = await settled(t, PAGE);
  check('Rounding: rounded runtimes, "3 Seasons", every season and episode, no notes', r.labels.length > 0 && r.labels.every((l) => l.startsWith('~')) && r.count === '3 Seasons' && r.tabsListed.length === 3 && r.trays.every((x) => x.shown) && !r.tabNote && !r.note && r.latest && r.latest.shown, JSON.stringify(r));
  await setSite('vague');

  // ---------- 2. A daily show ----------
  const d = await open(DAILY);
  await waitFor(d, `document.querySelectorAll('li[data-testid="episode-card"][data-obf-item]').length > 2`, 25000);
  await sleep(1500);
  r = await settled(d, PAGE);
  check('daily show: runtimes hidden (stand-ins at Vague)', r.runtimes > 4 && r.runtimesShown.length === 0 && r.oursShown > 2, JSON.stringify(r));
  check('daily show: newest first, so the list is left whole (no note)', r.episodesShown.length === r.episodes && r.episodes > 4 && !r.note, JSON.stringify(r));

  // ---------- 3. A film, and the Movies page ----------
  const f = await open(FILM);
  await waitFor(f, `!!document.querySelector('[data-testid="dt-hero-id"][data-obf-item]')`, 25000);
  await sleep(1000);
  r = await evaluate(f, PAGE);
  check('film page: its runtime hidden, a stand-in in its place', r.runtimes >= 1 && r.runtimesShown.length === 0 && r.oursShown >= 1, JSON.stringify(r));
  check("film page: read by the film's name", r.keys.includes('Criminal Justice'), JSON.stringify(r.keys));
  await shot(f, 'hs-film.png');

  const m = await open(MOVIES);
  await waitFor(m, `!!document.querySelector('[data-testid="masthead-container"][data-obf-item]')`, 25000);
  // The hero turns to the next title every few seconds: wait for one that has settled.
  await waitFor(m, `(() => { ${SHOWN} return [...document.querySelectorAll('[data-testid="masthead-container"] .obf-hs-badge')].some(shown); })()`, 8000);
  r = await evaluate(m, PAGE);
  check('Movies: the hero\'s runtime hidden', r.runtimes >= 1 && r.runtimesShown.length === 0 && r.oursShown >= 1, JSON.stringify(r));
  const at = await evaluate(m, `(() => { const c = document.querySelector('[data-testid="tray-card-default"]'); c.scrollIntoView({ block: 'center' }); const b = c.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })()`);
  await mouse(m, at[0] - 5, at[1]);
  await mouse(m, at[0], at[1]);
  const hovered = await waitFor(m, `!!document.querySelector('[data-testid="tray-card-hover"] [data-testid="card-hover-tags-container"]')`, 6000);
  await sleep(800);
  r = await evaluate(m, `(() => { ${SHOWN} const box = document.querySelector('[data-testid="tray-card-hover"]'); const dur = box && box.querySelector('[data-obf-dur]'); const badge = box && box.querySelector('.obf-hs-badge');
    return { box: !!box, item: box && box.dataset.obfItem, key: box && box.dataset.obfKey, dur: dur && dur.textContent.trim(), durShown: shown(dur), badge: badge && shown(badge) ? (badge.querySelector('[data-label]') || badge).getAttribute('data-label') : null }; })()`);
  check("Movies: a poster's hover box has its runtime hidden, a stand-in shown (hover reveal is off at Vague)", hovered && r.dur && !r.durShown && r.badge, JSON.stringify(r));
  await shot(m, 'hs-hover.png');

  // ---------- 4. The player ----------
  await setSite('vague', { 'player.showBar': true });
  const p = await open(CLIP);
  const playing = await waitFor(p, `(() => { const v = document.querySelector('#video-container video'); return v && !v.paused && v.currentTime > 1 && v.duration > 600; })()`, 45000);
  check('player: a free clip plays', playing, JSON.stringify(await evaluate(p, PLAYER)));
  if (playing) {
    const wake = async () => {
      await mouse(p, 600, 400);
      await mouse(p, 640, 420);
      await sleep(400);
    };
    await wake();
    await waitFor(p, `!!document.querySelector('.obf-time-info')?.isConnected && !!document.querySelector('[data-obf-hs-seek] .obf-track')`, 5000);
    let s = await evaluate(p, PLAYER);
    check('player: protected, with the title on show', s.protect && !!s.title, JSON.stringify(s));
    check("player: JioHotstar's time remaining hidden, ours there instead", !s.remainingShown && s.clockShown && /left|Long|Short|Medium|Very/i.test(s.clock || ''), JSON.stringify(s));
    check('player: our clock stays inside the player', s.clockRect && s.clockRect[0] + s.clockRect[2] <= s.playerRect[0] + s.playerRect[2], JSON.stringify(s));
    check("player: JioHotstar's seek bar hidden, our track in its box", !s.seekShown && s.trackShown && s.trackInBox && s.trackRect[2] > 100, JSON.stringify(s));
    check('player: our skip buttons are there', s.skips.length >= 2, JSON.stringify(s));
    // Our track and clock stay put while the controls are up (they once hopped between two
    // boxes on every redraw, and flickered).
    const watching = evaluate(p, `new Promise((done) => {
      let moves = 0;
      const ob = new MutationObserver((ms) => { for (const m of ms) for (const n of [...m.addedNodes, ...m.removedNodes]) if (n.nodeType === 1 && n.matches('.obf-track, .obf-time-info')) moves++; });
      ob.observe(document.querySelector('[data-testid="player-space-container"]'), { childList: true, subtree: true });
      setTimeout(() => (ob.disconnect(), done(moves)), 1500);
    })`);
    await wake(); // (keeps the controls up meanwhile)
    const hops = await watching;
    check('player: our track and clock stay put (no flicker)', hops === 0, String(hops));
    await shot(p, 'hs-player.png');

    const before = s.video.t;
    await evaluate(p, `[...document.querySelectorAll('.obf-skip')].find((b) => /forward 1 minute/i.test(b.getAttribute('aria-label') || '')).click()`);
    const moved = await waitFor(p, `(() => { const v = document.querySelector('#video-container video'); return !v.paused && v.readyState >= 3 && v.currentTime > ${before + 55}; })()`, 15000);
    s = await evaluate(p, PLAYER);
    check('player: "Forward 1 minute" seeks ahead, and the video plays on', moved && s.video.t > before + 55 && s.video.t < before + 75, `${before} → ${JSON.stringify(s.video)}`);

    // Hovering JioHotstar's own bar names the time at the pointer: with its bar shown (Normal),
    // the picture shows, the time doesn't.
    await setSite('vague', { 'player.progressBar': 'native' });
    await sleep(800);
    await wake();
    s = await evaluate(p, PLAYER);
    check("player: Normal shows JioHotstar's bar (time remaining still hidden)", s.seekShown && !s.track && !s.remainingShown && s.clockShown, JSON.stringify(s));
    const seekAt = await evaluate(p, `(() => { const b = document.querySelector('[aria-label="Current position"]').closest('[role="button"]').getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })()`);
    await mouse(p, seekAt[0] - 10, seekAt[1]);
    await mouse(p, seekAt[0], seekAt[1]);
    await sleep(900);
    const preview = await evaluate(p, `(() => { ${SHOWN} const all = [...document.querySelectorAll('[data-testid="player-space-container"] [data-obf-hs-seek] *')].filter((e) => !e.children.length && /^\\d+:\\d\\d(:\\d\\d)?$/.test(e.textContent.trim())); return all.map((e) => [e.textContent.trim(), shown(e)]); })()`);
    check("player: hovering JioHotstar's bar, the preview's time is hidden", preview.length > 0 && preview.every(([, sh]) => !sh), JSON.stringify(preview));
    await shot(p, 'hs-preview.png');

    await setSite('peek');
    await sleep(800);
    await wake();
    s = await evaluate(p, PLAYER);
    check('player: Rounding rounds our clock ("~3 hr"), time remaining still hidden', s.protect && /~/.test(s.clock || '') && s.clockShown && !s.remainingShown, JSON.stringify(s));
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
