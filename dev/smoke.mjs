/*
 * End-to-end smoke test: loads the extension into headless Chrome and runs it against
 * dev/mock-youtube.html. Branded Chrome ignores --load-extension, so the extension is
 * loaded through the DevTools protocol (Extensions.loadUnpacked over --remote-debugging-pipe).
 *
 *   npm run smoke            # run checks
 *   CHROME=/path/to/chrome npm run smoke
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './cdp.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// ---------- 30s silent WAV so <video> has a real, finite duration ----------
function silentWav(seconds, rate = 8000) {
  const n = seconds * rate;
  const b = Buffer.alloc(44 + n);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34);
  b.write('data', 36); b.writeUInt32LE(n, 40); b.fill(128, 44);
  return b;
}

// ---------- serve the mock page ----------
const wav = silentWav(30);
const mock = readFileSync(join(ROOT, 'dev/mock-youtube.html'));
const server = createServer((req, res) => {
  if (req.url.startsWith('/tone.wav')) {
    res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': wav.length, 'accept-ranges': 'bytes' });
    return res.end(wav);
  }
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end(mock);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;

// ---------- copy the extension, pointing the YouTube scripts at the mock origin ----------
const work = mkdtempSync(join(tmpdir(), 'obf-smoke-'));
const extDir = join(work, 'ext');
cpSync(join(ROOT, 'manifest.json'), join(extDir, 'manifest.json'));
cpSync(join(ROOT, 'assets'), join(extDir, 'assets'), { recursive: true });
cpSync(join(ROOT, 'src'), join(extDir, 'src'), { recursive: true });
cpSync(join(ROOT, 'dev/reloader.js'), join(extDir, 'dev/reloader.js'));
const manifest = JSON.parse(readFileSync(join(extDir, 'manifest.json'), 'utf8'));
for (const cs of manifest.content_scripts) {
  if (cs.matches.some((m) => m.includes('youtube.com'))) cs.matches.push(`${ORIGIN}/*`);
}
manifest.host_permissions.push(`${ORIGIN}/*`); // so the auto-reloader refreshes the mock tab too
delete manifest.browser_specific_settings;
writeFileSync(join(extDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

// ---------- launch Chrome ----------
const browser = await launch();
const { send, open, evaluate, waitFor } = browser;
const errors = browser.errors; // uncaught exceptions in any page

// ---------- checks ----------
const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: !!ok, detail });
const css = (sel, prop) => `getComputedStyle(document.querySelector(${JSON.stringify(sel)}))[${JSON.stringify(prop)}]`;

let exitCode = 1;
try {
  const extId = await browser.loadExtension(extDir);
  check('extension loads', !!extId);

  // --- "Every video" on a story video ("Auto" is the default; tried further down) ---
  const setup = await open(`chrome-extension://${extId}/src/ui/options.html`);
  await waitFor(setup, `!!window.Obf && !!Obf.settings`);
  await evaluate(setup, `Obf.settings.updateFor('youtube', 'rules.mode', 'always')`);
  // The bar is Padded by default; start from Off to try the player's show/hide button.
  check('bar: Padded by default', await evaluate(setup, `Obf.settings.load().then(s => Obf.settings.forSite(s, 'youtube').player.progressBar === 'fuzzy')`));
  await evaluate(setup, `Obf.settings.updateFor('youtube', 'player.progressBar', 'off')`);
  let s = await open(`${ORIGIN}/watch?v=abc123`);
  check('page reaches protected state', await waitFor(s, `document.documentElement.classList.contains('obf-protect') && !document.documentElement.classList.contains('obf-pending')`));
  if (process.env.DEBUG) console.log(await evaluate(s, `JSON.stringify({ href: location.href, cls: document.documentElement.className, len: document.documentElement.outerHTML.length, title: document.title })`));
  check('duration hidden', (await evaluate(s, css('.ytp-time-duration', 'display'))) === 'none');
  check('elapsed time still shown', (await evaluate(s, css('.ytp-time-current', 'display'))) !== 'none');
  check('chapter title hidden', (await evaluate(s, css('.ytp-chapter-container', 'display'))) === 'none');
  check('native bar hidden', (await evaluate(s, css('.ytp-progress-bar', 'visibility'))) === 'hidden');
  check('buttons mounted (4 skips + bar toggle)', await waitFor(s, `document.querySelectorAll('.ytp-left-controls .obf-skip').length === 5`));
  check('skip buttons are icons, not text', await evaluate(s, `[...document.querySelectorAll('.obf-skip:not(.obf-bar-toggle)')].every(b => b.querySelector('svg.obf-icon') && b.getAttribute('aria-label'))`));
  check('skip labels read well', (await evaluate(s, `[...document.querySelectorAll('.obf-skip')].map(b => b.getAttribute('aria-label')).join(' | ')`)) ===
    'Back 1 minute | Back 10 seconds | Show progress bar (Obfuscator) | Forward 10 seconds | Forward 1 minute');
  check('bar off by default (no fake track)', !(await evaluate(s, `!!document.querySelector('.obf-track')`)));
  check('toggle shows "off"', (await evaluate(s, `document.querySelector('.obf-bar-toggle').getAttribute('aria-pressed')`)) === 'false');

  await evaluate(s, `document.querySelector('.obf-bar-toggle').click()`);
  check('toggle turns the bar on', await waitFor(s, `!!document.querySelector('.ytp-progress-bar-container > .obf-track') && document.querySelector('.obf-bar-toggle').getAttribute('aria-pressed') === 'true'`));
  check('fake track visible', (await evaluate(s, css('.obf-track', 'visibility'))) === 'visible');
  check('native bar still hidden under it', (await evaluate(s, css('.ytp-progress-bar', 'visibility'))) === 'hidden');
  check('known thumbnail badge hidden', (await evaluate(s, css('ytd-thumbnail-overlay-time-status-renderer', 'opacity'))) === '0');
  check('unknown badge found by its text', await waitFor(s, `!!document.querySelector('.new-badge[data-obf-dur]')`));
  check('…and hidden (always mode)', (await evaluate(s, css('.new-badge', 'opacity'))) === '0');
  check('comment timestamp masked', await waitFor(s, `document.querySelector('#ts').hasAttribute('data-obf-ts')`));
  check('normal comment link untouched', !(await evaluate(s, `document.querySelector('#plain').hasAttribute('data-obf-ts')`)));

  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: '5', code: 'Digit5', text: '5' }, s);
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: '5', code: 'Digit5' }, s);
  // Playlist: "3 / 86" → "3 / ?", only the next video listed, FINALE hidden.
  check('playlist header masked', await waitFor(s, `document.querySelector('yt-formatted-string.index-message').getAttribute('data-obf-plpos') === '3'`));
  check('playlist header shows "3 / ?"', (await evaluate(s, `getComputedStyle(document.querySelector('yt-formatted-string.index-message'), '::after').content`)) === '"3 / ?"');
  check('player playlist button masked', (await evaluate(s, `document.querySelector('.ytp-playlist-menu-button-text').getAttribute('data-obf-plpos')`)) === '3');
  // Blackout lists no upcoming parts at all (other levels list 1–3).
  check('upcoming items (incl. FINALE) hidden', (await evaluate(s, `['#pl-4','#pl-5','#pl-86'].every(q => getComputedStyle(document.querySelector(q)).display === 'none')`)) === true);
  check('panel: "Later videos hidden" note with a "Show the next 3" button', await evaluate(s, `(() => { const n = document.querySelector('ytd-playlist-panel-renderer #items + .obf-later'); return !!n && /Later videos hidden by Obfuscator/.test(n.textContent) && n.querySelector('button')?.textContent === 'Show the next 3'; })()`));
  await evaluate(s, `document.querySelector('.obf-later[data-kind=panel] button').click()`);
  check('panel: the button lists the next 3 (parts 4, 5 and 86 here)', await waitFor(s, `['#pl-4','#pl-5','#pl-86'].every(q => getComputedStyle(document.querySelector(q)).display !== 'none')`));
  check('earlier items still listed', (await evaluate(s, css('#pl-1', 'display'))) !== 'none');

  // "LIVE" can't spoil anything: it stays visible while durations are hidden.
  const liveBadge = `document.querySelector('#item-live yt-thumbnail-badge-view-model')`;
  const shown = (q) => `(() => { for (let el = ${q}; el; el = el.parentElement) if (getComputedStyle(el).opacity === '0') return false; return true; })()`;
  check('LIVE badge on a stream thumbnail stays visible', await waitFor(s, shown(liveBadge)), String(await evaluate(s, `${liveBadge}.outerHTML`)));
  check('…while duration badges stay hidden', (await evaluate(s, css('ytd-thumbnail-overlay-time-status-renderer', 'opacity'))) === '0');
  // YouTube recycles nodes: if the LIVE badge node gets a duration, it must be hidden before it paints.
  check('recycled LIVE badge with a duration is hidden at once', await evaluate(s, `(async () => {
    document.querySelector('#item-live .yt-badge-shape__text').textContent = '45:10';
    await Promise.resolve();
    const hidden = !${shown(liveBadge)};
    document.querySelector('#item-live .yt-badge-shape__text').textContent = 'LIVE';
    return hidden; })()`));
  check('…and shows again when it is LIVE again', await waitFor(s, shown(liveBadge)));

  check('number keys are left to YouTube (no key blocking any more)', (await evaluate(s, 'window.digitKeysSeen')) === 1, String(await evaluate(s, 'window.digitKeysSeen')));

  await evaluate(s, `(async () => { const v = document.querySelector('video'); await new Promise(r => v.readyState >= 1 ? r() : v.addEventListener('loadedmetadata', r, {once:true})); v.currentTime = 12; await new Promise(r => v.addEventListener('seeked', r, {once:true})); })()`);
  await waitFor(s, `parseFloat(document.querySelector('.obf-track-fill').style.width) > 0`);
  const fill = await evaluate(s, `parseFloat(document.querySelector('.obf-track-fill').style.width)`);
  // 12s of 30s is 40% on a real bar; padded by 1.3–2.2× it must land between ~18% and ~31%.
  check('fake bar is padded', fill > 17 && fill < 31.5, `fill=${fill.toFixed(1)}% (real position would be 40%)`);

  await evaluate(s, `document.querySelector('.obf-skip[aria-label="Forward 10 seconds"]').click()`);
  const t = await evaluate(s, `new Promise(r => setTimeout(() => r(document.querySelector('video').currentTime), 300))`);
  check('+10s skip button works', Math.abs(t - 22) < 0.6, `currentTime=${t}`);

  // Clicking far right on the bar must not jump past what was watched (furthest = 22s).
  const box = await evaluate(s, `(() => { const r = document.querySelector('.obf-track').getBoundingClientRect(); return {x: r.right - 3, y: r.top + r.height / 2}; })()`);
  for (const type of ['mousePressed', 'mouseReleased'])
    await send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 }, s);
  const t2 = await evaluate(s, `new Promise(r => setTimeout(() => r(document.querySelector('video').currentTime), 300))`);
  check('clicking ahead stops at furthest watched point', t2 <= 22.6 && t2 >= 21, `currentTime=${t2}`);

  const opt = await open(`chrome-extension://${extId}/src/ui/options.html`);
  check('options page renders', await waitFor(opt, `document.querySelectorAll('#leaks input').length === 7 && document.querySelectorAll('#playlist-rows :is(input, select)').length === 2 && document.querySelectorAll('#level-cards input').length === 4`));
  const visible = (id) => `!!document.getElementById('${id}').offsetParent`;
  check('options: opens on General: where it runs, wording, advanced; no site picker or rules', await evaluate(opt, `document.body.dataset.view === 'general' && document.getElementById('tab-general').getAttribute('aria-selected') === 'true' && ${visible('s-general')} && !${visible('s-rules')} && ${visible('s-wording')} && ${visible('s-advanced')} && !${visible('s-level')} && !${visible('s-see')} && !${visible('scope')} && document.querySelectorAll('#sites .site-link').length === 5`));
  if (process.env.SHOTS) writeFileSync(join(process.env.SHOTS, 'options-general.png'), await browser.screenshot(opt, { width: 1280, height: 900 }));
  // The in-player bar button above turned the bar on. The bar isn't part of a level, so
  // that leaves Blackout as it is.
  check('options: the player\'s bar button keeps the level (Blackout, not Custom)', await waitFor(opt, `document.getElementById('custom-note').hidden && document.querySelector('#level-cards input:checked')?.value === 'blackout' && document.getElementById('progressBar').value === 'off'`));
  check('blackout: no stand-in badges or clock text', await evaluate(s, `!document.querySelector('.obf-badge:not([data-style=playlist])') && !document.querySelector('.obf-time-info:not([hidden])')`));
  const plBadge = () => evaluate(s, `(() => { const b = document.querySelector('#item-playlist .obf-badge'); return b && getComputedStyle(b).display !== 'none' ? b.getAttribute('data-label') : null; })()`);
  check('blackout: a playlist\'s size just says "Playlist"', await waitFor(s, `document.querySelector('#item-playlist .obf-badge')?.getAttribute('data-label') === 'Playlist'`) && (await plBadge()) === 'Playlist', String(await plBadge()));
  check('blackout: the real "62 videos" stays hidden', (await evaluate(s, `getComputedStyle(document.querySelector('#item-playlist yt-thumbnail-overlay-badge-view-model')).opacity`)) === '0');
  // Search results: a playlist card lists its first videos as "title · 26:03".
  const lineShown = (id) => evaluate(s, `(() => { const a = document.getElementById('${id}'); return getComputedStyle(a).fontSize === '0px' ? JSON.parse(getComputedStyle(a, '::before').content) : a.textContent; })()`);
  check('blackout: a playlist card\'s video lines lose their lengths', await waitFor(s, `document.getElementById('line-1').getAttribute('data-obf-line') === 'Part 1 - The Phantom Pokemon!'`) && (await lineShown('line-1')) === 'Part 1 - The Phantom Pokemon!' && (await lineShown('line-2')) === "Part 2 - Brock's Tournament!", `${await lineShown('line-1')} | ${await lineShown('line-2')}`);
  check('"View full playlist" is a button', await evaluate(s, `(() => { const cs = getComputedStyle(document.getElementById('view-full')); return cs.display === 'inline-flex' && cs.height === '32px' && cs.backgroundColor === 'rgb(242, 242, 242)' && cs.color === 'rgb(15, 15, 15)' && getComputedStyle(document.getElementById('view-full'), '::before').width === '18px'; })()`));
  await evaluate(s, `document.documentElement.setAttribute('dark', '')`);
  check('"View full playlist" is light on dark in the dark theme', await evaluate(s, `(() => { const cs = getComputedStyle(document.getElementById('view-full')); return cs.backgroundColor === 'rgb(39, 39, 39)' && cs.color === 'rgb(241, 241, 241)'; })()`));
  await evaluate(s, `document.documentElement.removeAttribute('dark')`);
  if (process.env.SHOTS) {
    await evaluate(s, `document.getElementById('item-search-pl').scrollIntoView({ block: 'center' })`);
    writeFileSync(join(process.env.SHOTS, 'search-playlist-card.png'), await browser.screenshot(s));
  }

  // --- Levels: pick each from the options page, then look at the mock page ---
  // The mock page is YouTube, and the settings page opens on YouTube: per-site fields are
  // read and written through YouTube's own copy, like the page does.
  const asYT = (body) => `Obf.settings.load().then(raw => { const s = Obf.settings.forSite(raw, 'youtube'); ${body}; return Obf.settings.save(Obf.settings.commitSite(raw, 'youtube', s)); })`;
  const ytNow = (expr) => `Obf.settings.load().then(raw => { const s = Obf.settings.forSite(raw, 'youtube'); return ${expr}; })`;
  const pickLevel = async (id, site = 'youtube') => {
    await evaluate(opt, `document.querySelector('#level-cards input[value=${id}]').click()`);
    // A clicked radio is checked straight away, before the level is saved and the page
    // re-rendered (which is what enables the switches), so wait for the saved settings.
    await waitFor(opt, `Obf.settings.load().then(s => Obf.presets.current(Obf.settings.forSite(s, '${site}'), '${site}') === '${id}')`);
    await waitFor(opt, `document.querySelector('#level-cards input:checked')?.value === '${id}'`);
    await new Promise((r) => setTimeout(r, 50));
  };
  const badge = (item) => evaluate(s, `document.querySelector('${item} .obf-badge')?.getAttribute('data-label') ?? null`);
  const badgeShown = (item) => evaluate(s, `(() => { const b = document.querySelector('${item} .obf-badge'); return !!b && getComputedStyle(b).display !== 'none' && getComputedStyle(b, '::before').content.length > 2; })()`);
  const clockText = () => evaluate(s, `document.querySelector('.ytp-time-contents .obf-time-info')?.textContent ?? null`);

  await pickLevel('vague');
  check('vague: thumbnail says "Medium" (12:34)', await waitFor(s, `document.querySelector('#item-protect .obf-badge')?.getAttribute('data-label') === 'Medium'`), String(await badge('#item-protect')));
  check('vague: badge is drawn', await badgeShown('#item-protect'));
  check('vague: a playlist card\'s video lines say a word for the length', await waitFor(s, `/^Part 1 - The Phantom Pokemon! · (Short|Medium|Long|Very long)$/.test(document.getElementById('line-1').getAttribute('data-obf-line'))`), String(await lineShown('line-1')));
  check('vague: a playlist of 62 is a "Long playlist"', await waitFor(s, `document.querySelector('#item-playlist .obf-badge')?.getAttribute('data-label') === 'Long playlist'`) && (await plBadge()) === 'Long playlist', String(await plBadge()));
  check('vague: real badge still hidden', (await evaluate(s, css('ytd-thumbnail-overlay-time-status-renderer', 'opacity'))) === '0');
  check('vague: unknown badge says "Very long" (1:02:03)', (await badge('#item-reveal')) === 'Very long');
  check('vague: player says " / Short · Nearly there"', await waitFor(s, `document.querySelector('.obf-time-info')?.textContent === ' / Short · Nearly there'`), String(await clockText()));
  check('vague: clock sits after the hidden real duration', await evaluate(s, `document.querySelector('.ytp-time-duration').nextElementSibling?.className === 'obf-time-info'`));
  check('vague: real duration still hidden', (await evaluate(s, css('.ytp-time-duration', 'display'))) === 'none');
  check('vague: the bar stays as the player\'s button left it (levels leave it alone)', await evaluate(s, `!!document.querySelector('.ytp-progress-bar-container > .obf-track') && document.querySelector('.obf-bar-toggle')?.getAttribute('aria-pressed') === 'true'`));

  await pickLevel('peek');
  check('peek: thumbnail rounded ("~15 min")', await waitFor(s, `document.querySelector('#item-protect .obf-badge')?.getAttribute('data-label') === '~15 min'`), String(await badge('#item-protect')));
  check('peek: a playlist card\'s video lines are rounded', await waitFor(s, `/^Part 2 - Brock's Tournament! · ~\\d+ min$/.test(document.getElementById('line-2').getAttribute('data-obf-line'))`), String(await lineShown('line-2')));
  check('peek: a playlist of 62 reads "~60 videos"', await waitFor(s, `document.querySelector('#item-playlist .obf-badge')?.getAttribute('data-label') === '~60 videos'`) && (await plBadge()) === '~60 videos', String(await plBadge()));
  check('peek: player rounded', await waitFor(s, `document.querySelector('.obf-time-info')?.textContent === ' / ~1 min · Under a minute left'`), String(await clockText()));
  check('peek: chapters back (not hidden at this level)', (await evaluate(s, css('.ytp-chapter-container', 'display'))) !== 'none');

  // --- Decoy: a switch on top of Rounding/Vague, not a level ---
  await evaluate(opt, `document.getElementById('decoy').click()`);
  check('decoy: switching it on keeps the level (Rounding, not Custom)', await waitFor(opt, `document.getElementById('decoy').checked && document.querySelector('#level-cards input:checked')?.value === 'peek' && document.getElementById('custom-note').hidden`));
  check('decoy on Rounding: page receives the switch', await waitFor(opt, ytNow(`s.display.decoy === true`)));
  await new Promise((r) => setTimeout(r, 400));
  check('decoy on Rounding: thumbnail still reads rounded', /^~\d+ min$/.test((await badge('#item-protect')) || ''), String(await badge('#item-protect')));
  check('decoy on Rounding: player still reads like Rounding', /^ \/ ~\d+ min · (Under a minute left|~\d+ min left)$/.test((await clockText()) || ''), String(await clockText()));
  // Clock style makes the wrong numbers visible (and the decoy bar matches them).
  await evaluate(opt, asYT(`Object.assign(s.display, { thumbnails: 'exact', playerTotal: 'exact', timeLeft: 'exact' }); s.player.progressBar = 'decoy'`));
  check('decoy clocks: thumbnail shows a believable clock that isn\'t 12:34', await waitFor(s, `/^\\d+:\\d\\d$/.test(document.querySelector('#item-protect .obf-badge')?.getAttribute('data-label') || '')`) && (await badge('#item-protect')) !== '12:34', String(await badge('#item-protect')));
  const decoyBadge = await badge('#item-protect');
  check('decoy clocks: real thumbnail badge stays hidden', (await evaluate(s, css('ytd-thumbnail-overlay-time-status-renderer', 'opacity'))) === '0');
  await waitFor(s, `/left$/.test(document.querySelector('.obf-time-info')?.textContent || '')`);
  const decoyClock = await clockText();
  check('decoy clocks: player shows a wrong total and time left', /^ \/ \d+:\d\d · \d+:\d\d left$/.test(decoyClock || '') && !decoyClock.includes('0:30'), String(decoyClock));
  check('decoy clocks: real total stays hidden', (await evaluate(s, css('.ytp-time-duration', 'display'))) === 'none');
  check('decoy bar is drawn', await waitFor(s, `!!document.querySelector('.ytp-progress-bar-container > .obf-track')`));
  check('a bar style picked in the settings has no show/hide button in the player', await waitFor(s, `!document.querySelector('.obf-bar-toggle') && document.querySelectorAll('.ytp-left-controls .obf-skip').length === 4`));
  const decoyAgain = await evaluate(s, `(async () => { const b = document.querySelector('#item-protect .obf-badge'); b.remove(); await new Promise(r => setTimeout(r, 50)); document.body.append(document.createElement('i')); await new Promise(r => setTimeout(r, 400)); return document.querySelector('#item-protect .obf-badge')?.getAttribute('data-label'); })()`);
  check('decoy: same video gets the same decoy', decoyAgain === decoyBadge, `${decoyBadge} vs ${decoyAgain}`);
  await pickLevel('vague');
  check('decoy on Vague: words on thumbnails, switch kept', await waitFor(s, `['Short', 'Medium', 'Long', 'Very long'].includes(document.querySelector('#item-protect .obf-badge')?.getAttribute('data-label'))`) && (await evaluate(opt, `document.getElementById('decoy').checked`)), String(await badge('#item-protect')));
  check('Vague keeps the Subversion bar picked in the settings', await evaluate(opt, ytNow(`s.player.progressBar === 'decoy'`)) && (await evaluate(s, `!!document.querySelector('.ytp-progress-bar-container > .obf-track') && !document.querySelector('.obf-bar-toggle')`)));
  await evaluate(opt, asYT(`s.player.progressBar = 'off'`));
  check('bar back to Off: the player\'s show/hide button is back', await waitFor(s, `document.querySelectorAll('.ytp-left-controls .obf-skip').length === 5 && !!document.querySelector('.obf-bar-toggle')`));
  await pickLevel('blackout');
  check('decoy at Blackout: switch disabled (nothing to skew)', await waitFor(opt, `document.getElementById('decoy').disabled`));
  await pickLevel('peek');
  await evaluate(opt, `document.getElementById('decoy').click()`);
  check('decoy: switching it off restores real rounding', await waitFor(s, `document.querySelector('#item-protect .obf-badge')?.getAttribute('data-label') === '~15 min' && document.querySelector('.obf-time-info')?.textContent === ' / ~1 min · Under a minute left'`), `${await badge('#item-protect')} |${await clockText()}`);

  // --- Colour coding: another switch on top of Rounding/Vague ---
  const tint = (sel) => evaluate(s, `(() => { const b = document.querySelector(${JSON.stringify(sel)}); return b ? getComputedStyle(b).backgroundColor : null; })()`);
  await evaluate(opt, `document.getElementById('colorCode').click()`);
  check('colour: switching it on keeps the level (Rounding, not Custom)', await waitFor(opt, `document.getElementById('colorCode').checked && document.querySelector('#level-cards input:checked')?.value === 'peek' && document.getElementById('custom-note').hidden && document.getElementById('preview-level').textContent === 'Rounding + Colour'`));
  // 12:34 is "Medium" → green; the 30 s video in the player is "Short" → light green.
  check('colour: thumbnail badge is tinted green for a medium video', await waitFor(s, `getComputedStyle(document.querySelector('#item-protect .obf-badge')).backgroundColor === 'rgb(74, 222, 128)'`), String(await tint('#item-protect .obf-badge')));
  check('colour: a playlist of 62 is tinted amber, like a long video', await waitFor(s, `getComputedStyle(document.querySelector('#item-playlist .obf-badge')).backgroundColor === 'rgb(251, 191, 36)' && document.querySelector('#item-playlist .obf-badge').getAttribute('data-label') === '~60 videos'`), String(await tint('#item-playlist .obf-badge')));
  check('colour: badge text is dark on the light tint', (await evaluate(s, `getComputedStyle(document.querySelector('#item-protect .obf-badge')).color`)) === 'rgb(15, 15, 15)');
  check('colour: player total and time left become light green pills', await waitFor(s, `['.obf-time-total', '.obf-time-left'].every(q => getComputedStyle(document.querySelector(q)).backgroundColor === 'rgb(187, 247, 208)')`), `${await tint('.obf-time-total')} ${await tint('.obf-time-left')}`);
  check('colour: wording is unchanged, separators are not tinted', (await clockText()) === ' / ~1 min · Under a minute left' && (await tint('.obf-time-sep')) === 'rgba(0, 0, 0, 0)', String(await clockText()));
  // Clock style: our tinted clock replaces the site's (same real numbers, since Decoy is off).
  await evaluate(opt, asYT(`Object.assign(s.display, { thumbnails: 'exact', playerTotal: 'exact' })`));
  check('colour + clocks: thumbnail shows the real clock, tinted', await waitFor(s, `document.querySelector('#item-protect .obf-badge')?.getAttribute('data-label') === '12:34'`) && (await tint('#item-protect .obf-badge')) === 'rgb(74, 222, 128)', `${await badge('#item-protect')} ${await tint('#item-protect .obf-badge')}`);
  check('colour + clocks: the site\'s own badge and total are replaced, not doubled', (await evaluate(s, css('ytd-thumbnail-overlay-time-status-renderer', 'opacity'))) === '0' && (await evaluate(s, css('.ytp-time-duration', 'display'))) === 'none' && /^ \/ 0:30/.test((await clockText()) || ''), String(await clockText()));
  await evaluate(opt, `Obf.settings.update('display.colorScheme', 'viridis')`);
  check('colour: scheme can be changed (viridis)', await waitFor(s, `getComputedStyle(document.querySelector('#item-protect .obf-badge')).backgroundColor === 'rgb(63, 182, 115)'`), String(await tint('#item-protect .obf-badge')));
  check('colour: settings legend shows one pill per word', await waitFor(opt, `document.querySelectorAll('#color-legend .legend-row').length === 2 && [...document.querySelectorAll('#color-legend .legend-row:first-child .pill')].map(p => p.textContent).join() === 'Short,Medium,Long,Very long'`));
  await evaluate(opt, `Obf.settings.update('display.colorScheme', 'heatReverse')`);
  check('colour: red to green turns the scale round (a 12:34 video goes amber, short ones red)', await waitFor(s, `getComputedStyle(document.querySelector('#item-protect .obf-badge')).backgroundColor === 'rgb(251, 191, 36)'`) && await waitFor(opt, `getComputedStyle(document.querySelector('#color-legend .legend-row:first-child .pill')).backgroundColor === 'rgb(248, 113, 113)' && [...document.getElementById('scheme').options].map(o => o.value).join() === 'heat,heatReverse,viridis'`), String(await tint('#item-protect .obf-badge')));
  check('wording: each tuning card says, briefly, which level it is for (Acts needs no note); "no limit" fits its box', await evaluate(opt, `[...document.querySelectorAll('#s-wording h3')].filter(h => h.firstChild.textContent.trim() !== 'Acts').every(h => /^\\(.+\\)$/.test(h.querySelector('.for')?.textContent || '')) && !document.querySelector('[data-buckets="display.acts"]').closest('.card').querySelector('.for') && [...document.querySelectorAll('#s-wording .for')].slice(0, 4).map(f => f.textContent).join('|') === '(Rounding level)|(Vague)|(Vague)|(Rounding and Vague)' && (() => { const i = document.querySelector('[data-buckets="display.timeLeftLabels"] input[type=number][placeholder="no limit"]'); return !!i && i.scrollWidth <= i.clientWidth; })() && document.querySelector('[data-buckets="display.acts"] input[type=number]:placeholder-shown')?.placeholder === 'rest' && [...document.querySelectorAll('[data-buckets="display.timeLeftLabels"] input[type=text]')].map(i => i.value).join() === 'Nearly there,Some time left,Under an hour,Over an hour'`));
  await evaluate(opt, `Obf.settings.update('display.colorScheme', 'heat')`);
  await pickLevel('blackout');
  check('colour at Blackout: switch disabled (nothing to tint)', await waitFor(opt, `document.getElementById('colorCode').disabled`));
  check('colour at Blackout: "Playlist" stays untinted (a colour would give its size away)', await waitFor(s, `(() => { const b = document.querySelector('#item-playlist .obf-badge'); return !!b && b.getAttribute('data-label') === 'Playlist' && !b.hasAttribute('data-tint') && getComputedStyle(b).backgroundColor === 'rgba(0, 0, 0, 0.6)'; })()`), String(await tint('#item-playlist .obf-badge')));
  await pickLevel('peek');
  await evaluate(opt, `document.getElementById('colorCode').click()`);
  check('colour: switching it off removes every tint', await waitFor(s, `(() => { const b = document.querySelector('#item-protect .obf-badge'); return !!b && !b.getAttribute('style') && !b.hasAttribute('data-tint') && getComputedStyle(b).backgroundColor === 'rgba(0, 0, 0, 0.6)' && !document.querySelector('.obf-time-info [data-obf-pill]') && getComputedStyle(document.querySelector('.obf-time-total')).backgroundColor === 'rgba(0, 0, 0, 0)'; })()`), await evaluate(s, `document.querySelector('#item-protect .obf-badge')?.outerHTML + ' ' + document.querySelector('.obf-time-info')?.outerHTML`));

  // --- Time left switch: drops time left from the player, keeps the level ---
  await evaluate(opt, `document.getElementById('showTimeLeft').click()`);
  check('time left off: player keeps the total, drops time left', await waitFor(s, `document.querySelector('.obf-time-info')?.textContent === ' / ~1 min'`), String(await clockText()));
  check('time left off: still Rounding, not Custom', await evaluate(opt, `document.querySelector('#level-cards input:checked')?.value === 'peek' && document.getElementById('custom-note').hidden && document.getElementById('preview-level').textContent === 'Rounding, no time left'`), await evaluate(opt, `document.getElementById('preview-level').textContent`));
  check('time left off: settings example says why', await evaluate(opt, `document.querySelector('[data-example=timeLeft]').textContent.includes('Time left switch is off')`));
  await pickLevel('blackout');
  check('time left at Blackout: switch disabled (nothing to hide)', await waitFor(opt, `document.getElementById('showTimeLeft').disabled`));
  await pickLevel('peek');
  await evaluate(opt, `document.getElementById('showTimeLeft').click()`);
  check('time left on again: back in the player', await waitFor(s, `document.querySelector('.obf-time-info')?.textContent === ' / ~1 min · Under a minute left'`), String(await clockText()));

  // --- Decoy range: two handles on one slider ---
  const rangeOut = () => evaluate(opt, `document.getElementById('decoy-range-out').textContent`);
  const drag = (id, value) => evaluate(opt, `(() => { const i = document.getElementById('${id}'); i.value = '${value}'; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const range = () => evaluate(opt, `Obf.settings.load().then(s => [s.display.decoyMin, s.display.decoyMax].join())`);
  check('decoy range: default is 15–50%', (await rangeOut()) === 'off by 15–50%' && (await range()) === '0.15,0.5', `${await rangeOut()} ${await range()}`);
  await drag('decoy-max', 0.8);
  check('decoy range: dragging the upper handle saves it', await waitFor(opt, `document.getElementById('decoy-range-out').textContent === 'off by 15–80%'`) && (await range()) === '0.15,0.8', `${await rangeOut()} ${await range()}`);
  await drag('decoy-min', 0.9);
  check('decoy range: the lower handle pushes the upper one instead of crossing it', await waitFor(opt, `document.getElementById('decoy-range-out').textContent === 'off by 90%'`) && (await range()) === '0.9,0.9', `${await rangeOut()} ${await range()}`);
  await drag('decoy-max', 0);
  check('decoy range: the upper handle stops at 5% and pulls the lower one down', await waitFor(opt, `document.getElementById('decoy-range-out').textContent === 'off by 5%'`) && (await range()) === '0.05,0.05', `${await rangeOut()} ${await range()}`);
  await drag('decoy-min', 0.15);
  await drag('decoy-max', 0.5);
  check('decoy range: back to 15–50%', (await range()) === '0.15,0.5', await range());
  check('decoy range: both handles can be grabbed', await evaluate(opt, `(() => { const box = document.getElementById('decoy-range').getBoundingClientRect(); const at = (f) => document.elementFromPoint(box.left + 8 + (box.width - 16) * f, box.top + box.height / 2)?.id; document.getElementById('decoy-range').scrollIntoView({ block: 'center' }); const b = document.getElementById('decoy-range').getBoundingClientRect(); const hit = (f) => document.elementFromPoint(b.left + 8 + (b.width - 16) * f, b.top + b.height / 2)?.id; return hit(0.15 / 0.9) === 'decoy-min' && hit(0.5 / 0.9) === 'decoy-max'; })()`));

  // --- Off: the stop before Rounding. Only this site's switch moves; the level is remembered. ---
  await pickLevel('off');
  check('off: page is left alone (real length back, no stand-ins)', await waitFor(s, `!document.documentElement.classList.contains('obf-on') && getComputedStyle(document.querySelector('.ytp-time-duration')).display !== 'none' && !document.querySelector('.obf-badge')`));
  check('off: only YouTube is off, its level is remembered, switches are parked', await evaluate(opt, `Obf.settings.load().then(s => s.enabled === true && s.sites.youtube === false && s.perSite.youtube.preset === 'peek') && document.getElementById('decoy').disabled && document.getElementById('colorCode').disabled && document.getElementById('preview-level').textContent === 'Off'`));
  check('off: preview shows the site as normal', await evaluate(opt, `document.querySelector('#preview-thumbs .thumb-badge').textContent === '4:12' && document.querySelector('#preview-frames .mini-clock').textContent === '1:26 / 23:47'`), String(await evaluate(opt, `document.querySelector('#preview-frames .mini-clock').textContent`)));
  await pickLevel('peek');
  check('off → Rounding: protection is back', await waitFor(s, `document.documentElement.classList.contains('obf-on') && document.querySelector('#item-protect .obf-badge')?.getAttribute('data-label') === '~15 min'`) && (await evaluate(opt, `Obf.settings.load().then(s => s.sites.youtube === true)`)));

  // --- Per site: the settings page changes one site at a time ---
  const scopeTo = (site) => evaluate(opt, `(() => { const sel = document.getElementById('scope'); sel.value = '${site}'; sel.dispatchEvent(new Event('change')); })()`);
  check('per site: settings open on YouTube, which has its own copy', await evaluate(opt, `document.getElementById('scope').value === 'youtube' && [...document.querySelectorAll('[data-scope-chip]')].every(c => c.textContent === 'YouTube') && !document.getElementById('scope-reset').hidden`));
  await scopeTo('twitch');
  check('per site: Twitch is on its defaults (Blackout), not YouTube\'s Rounding', await waitFor(opt, `document.querySelector('#level-cards input:checked')?.value === 'blackout' && document.getElementById('scope-reset').hidden && document.querySelector('[data-scope-chip]').textContent === 'Twitch VODs' && location.search === '?site=twitch'`));
  await pickLevel('vague', 'twitch');
  check('per site: Vague is saved for Twitch only', await evaluate(opt, `Obf.settings.load().then(s => s.perSite.twitch.preset === 'vague' && s.perSite.youtube.preset === 'peek' && s.preset === 'blackout')`));
  await new Promise((r) => setTimeout(r, 400));
  check('per site: the YouTube page keeps Rounding', (await badge('#item-protect')) === '~15 min', String(await badge('#item-protect')));
  await scopeTo('youtube');
  check('per site: back on YouTube it still says Rounding', await waitFor(opt, `document.querySelector('#level-cards input:checked')?.value === 'peek'`));
  await scopeTo('twitch');
  await evaluate(opt, `document.getElementById('scope-reset').click()`);
  check('per site: "Reset to its defaults" forgets Twitch\'s copy', await waitFor(opt, `Obf.settings.load().then(s => !('twitch' in s.perSite)) && document.querySelector('#level-cards input:checked')?.value === 'blackout'`));
  check('per site: no "Default" to pick, every site is its own; Twitch says it is on its defaults', await waitFor(opt, `[...document.getElementById('scope').options].map(o => o.value).join() === Object.keys(Obf.settings.SITES).join() && /Twitch VODs is on its default settings/.test(document.getElementById('scope-help').textContent) && document.getElementById('scope-reset').hidden`), await evaluate(opt, `document.getElementById('scope-help').textContent`));
  await scopeTo('youtube');

  // --- Each site's page starts with its own on/off switch, the same one General lists ---
  check('site switch: first on the YouTube page, on, and no skip-buttons setting any more', await evaluate(opt, `(() => { const first = [...document.querySelectorAll('#main > section')].find(e => e.offsetParent); return first?.id === 's-site' && document.getElementById('site-master').checked && document.getElementById('site-master-name').textContent === 'Obfuscator on YouTube' && document.getElementById('site-master-help').hidden && !document.querySelector('[data-path="player.skipSteps"]'); })()`));
  await evaluate(opt, `document.getElementById('site-master').click()`);
  check('site switch: off turns YouTube off (as under General) and its level reads Off', await waitFor(opt, `Obf.settings.load().then(s => s.sites.youtube === false) && document.querySelector('#level-cards input:checked')?.value === 'off' && document.querySelector('#sites input[data-path="sites.youtube"]')?.checked === false && /Off: YouTube looks as normal/.test(document.getElementById('site-master-help').textContent)`));
  check('site switch: off greys out the rest of the page, not the switch itself', await waitFor(opt, `document.body.classList.contains('site-off') && getComputedStyle(document.getElementById('s-see')).opacity === '0.4' && getComputedStyle(document.getElementById('s-site')).opacity === '1'`));
  await evaluate(opt, `document.getElementById('site-master').click()`);
  check('site switch: back on', await waitFor(opt, `Obf.settings.load().then(s => s.sites.youtube === true) && document.getElementById('site-master').checked && !document.body.classList.contains('site-off')`));

  // --- Two pages: General and Websites ---
  check('options: Websites shows the site picker, level, what you see, bar, leaks and auto rules; not the shared sections', await evaluate(opt, `document.body.dataset.view === 'sites' && ${visible('scope')} && ${visible('s-level')} && ${visible('s-see')} && ${visible('bar-master')} && ${visible('s-leaks')} && ${visible('s-rules')} && ${visible('preview-thumbs')} && !${visible('s-general')} && !${visible('s-wording')}`));

  // --- Each site in its own colours; sections in order; the padding range only with Padded ---
  const accent = (p) => `getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()`;
  const themed = (site) => `(${accent()} === Obf.sites.SITES.${site}.theme[matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'][0] && document.documentElement.dataset.theme === '${site}')`;
  check('theme: Websites takes on YouTube\'s colour', await evaluate(opt, themed('youtube')), await evaluate(opt, accent()));
  check('options: Advanced (with Length leaks inside), Playlist hiding, Channel hiding, then Video type hiding', await evaluate(opt, `document.getElementById('s-see').contains(document.getElementById('s-leaks')) && document.getElementById('s-see').contains(document.getElementById('leaks')) && document.getElementById('s-leaks').tagName === 'H3' && document.getElementById('s-leaks').textContent === 'Length leaks' && document.getElementById('s-channels').compareDocumentPosition(document.getElementById('s-rules')) === Node.DOCUMENT_POSITION_FOLLOWING && document.querySelector('#s-channels h2').firstChild.textContent.trim() === 'Channel hiding' && !document.getElementById('s-bar') && [...document.querySelectorAll('.toc[data-tab=sites] a')].map(a => a.textContent).join() === 'Level,Advanced obfuscation,Playlist hiding,Channel hiding,Video type hiding'`),
    await evaluate(opt, `[...document.querySelectorAll('.toc[data-tab=sites] a')].map(a => a.textContent).join()`));
  // The progress bar: a card under Subversion, with a menu and a description that follows it.
  const setBar = (v) => evaluate(opt, `(() => { const b = document.getElementById('progressBar'); b.value = '${v}'; b.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  check('bar: a card right under Subversion, with a menu (no switch), no jump-keys setting, clicking ahead under Advanced', await evaluate(opt, `document.getElementById('decoy-master').nextElementSibling.id === 'bar-master' && !!document.querySelector('#bar-master select') && !document.querySelector('#bar-master input') && !document.querySelector('[data-path="player.blockJumpKeys"]') && document.getElementById('s-see').contains(document.querySelector('[data-path="player.forwardSeek"]')) && document.getElementById('s-see').contains(document.getElementById('fuzz-range'))`));
  const barNow = `document.getElementById('progressBar').value`;
  await evaluate(opt, `window.__bar = ${barNow}`);
  await setBar('fuzzy');
  check('bar: Padded is saved, the card is on, its description and the padding range follow', await waitFor(opt, `Obf.settings.load().then(s => s.perSite.youtube.player.progressBar === 'fuzzy') && document.getElementById('bar-master').classList.contains('on') && /^Padded:/.test(document.getElementById('bar-help').textContent) && ${visible('fuzz-range')}`), await evaluate(opt, `document.getElementById('bar-help').textContent`));
  await setBar('off');
  check('bar: Off has its own description, the card is off, and no padding range', await waitFor(opt, `!${visible('fuzz-range')} && !document.getElementById('bar-master').classList.contains('on') && /^Off: no bar/.test(document.getElementById('bar-help').textContent) && Obf.settings.load().then(s => s.perSite.youtube.player.progressBar === 'off')`));
  await setBar('decoy');
  check('bar: Subversion and Normal describe themselves too', await waitFor(opt, `/^Subversion:/.test(document.getElementById('bar-help').textContent)`) && (await setBar('native'), await waitFor(opt, `/^Normal:/.test(document.getElementById('bar-help').textContent)`)));
  await evaluate(opt, `(() => { const b = document.getElementById('progressBar'); b.value = window.__bar; b.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await waitFor(opt, `Obf.settings.load().then(s => s.perSite.youtube.player.progressBar === window.__bar)`);

  // --- Auto rules are per site, and each site shows only what it has ---
  const countShown = (sel) => `[...document.querySelectorAll('${sel}')].filter(el => el.offsetParent).length`;
  // ("Restore suggested rules" is live: YouTube was put on "Every video" at the top.)
  check('rules: YouTube has channel lists and its category table, all leaks and every bar style', await evaluate(opt, `${visible('alwaysChannels')} && ${visible('cats')} && ${countShown('[data-needs="categories:free"]')} === 0 && ${countShown('#leaks > [data-needs], #playlist-rows > [data-needs]')} === 9 && document.querySelectorAll('#progressBar option:not([hidden])').length === 4 && /YouTube/.test(document.getElementById('rules-intro').textContent) && !document.getElementById('rules-reset').disabled`), await evaluate(opt, `JSON.stringify({ ch: ${visible('alwaysChannels')}, cats: ${visible('cats')}, free: ${countShown('[data-needs="categories:free"]')}, leaks: ${countShown('#leaks > [data-needs], #playlist-rows > [data-needs]')}, bar: document.querySelectorAll('#progressBar option:not([hidden])').length, intro: document.getElementById('rules-intro').textContent, reset: document.getElementById('rules-reset').disabled, none: ${visible('leaks-none')} })`));
  // Video type hiding: categories first, a level each; then the title's Off and Blackout lists.
  check('rules: categories come first, with a column per level, and every category has one', await evaluate(opt, `(() => {
    const cards = [...document.querySelectorAll('#rules-body .card')].filter(c => c.offsetParent).map(c => c.querySelector('h3')?.textContent || c.querySelector('strong')?.textContent);
    const head = [...document.querySelectorAll('.cats th')].map(t => t.textContent).join();
    const rows = [...document.querySelectorAll('#cats tr')];
    const gaming = rows.find(r => r.firstChild.textContent === 'Gaming');
    return cards.join('|') === 'Video type hiding|Categories|Off when the title contains|Blackout when the title contains|When nothing matches'
      && head === 'Category,Off,Rounding,Vague,Blackout' && rows.every(r => r.querySelector('input:checked'))
      && gaming.querySelector('input:checked').value === 'vague'; })()`),
    await evaluate(opt, `[...document.querySelectorAll('#rules-body .card')].filter(c => c.offsetParent).map(c => c.querySelector('h3')?.textContent || c.querySelector('strong')?.textContent).join('|')`));
  await evaluate(opt, `[...document.querySelectorAll('#cats tr')].find(r => r.firstChild.textContent === 'Gaming').querySelector('input[value=blackout]').click()`);
  check('rules: picking Blackout for Gaming moves it out of Vague', await waitFor(opt, `Obf.settings.load().then(s => { const r = s.siteRules.youtube; return r.protectCategories.includes('Gaming') && !r.vagueCategories.includes('Gaming'); })`));
  await evaluate(opt, `[...document.querySelectorAll('#cats tr')].find(r => r.firstChild.textContent === 'Gaming').querySelector('input[value=vague]').click()`);
  await waitFor(opt, `Obf.settings.load().then(s => s.siteRules.youtube.vagueCategories.includes('Gaming'))`);
  check('rules: "When nothing matches" offers the site\'s level and the four levels', await evaluate(opt, `[...document.getElementById('unsure').options].map(o => o.textContent).join() === \`YouTube's level (\${document.querySelector('#level-cards input:checked').nextElementSibling.querySelector('.level-name')?.textContent || ''}),Off,Rounding,Vague,Blackout\` || /^YouTube's level/.test(document.getElementById('unsure').options[0].textContent) && [...document.getElementById('unsure').options].slice(1).map(o => o.textContent).join() === 'Off,Rounding,Vague,Blackout'`),
    await evaluate(opt, `[...document.getElementById('unsure').options].map(o => o.textContent).join()`));
  // Length leaks: each description says what you see as its switch is now.
  const chapterHelp = `document.querySelector('#leaks [data-leak=chapters] .small').textContent`;
  const helpOn = await evaluate(opt, chapterHelp);
  await evaluate(opt, `document.querySelector('#leaks [data-leak=chapters] input').click()`);
  // At Rounding chapters show (the switch is off); flipped on, the text says they're hidden.
  check('leaks: the description follows the switch (off: what shows; on: hidden)', /^Chapter titles and lists show/.test(helpOn) && await waitFor(opt, `document.querySelector('#leaks [data-leak=chapters] input').checked && /^No chapter titles/.test(${chapterHelp})`) && !/Switched on/.test(await evaluate(opt, `document.getElementById('leaks-intro').textContent`)), `${helpOn} → ${await evaluate(opt, chapterHelp)}`);
  await evaluate(opt, `document.querySelector('#leaks [data-leak=chapters] input').click()`);
  await waitFor(opt, `/^Chapter titles and lists show/.test(${chapterHelp})`);
  await scopeTo('twitch');
  check('playlist hiding: no section or link on Twitch (it has no playlists)', await waitFor(opt, `!${visible('s-playlists')} && !document.getElementById('playlist-nav').offsetParent`));
  check('rules: Twitch has channels and typed-in categories (games), its own suggestions, our bar, its two leaks (chapters, watched bar)', await waitFor(opt, `${visible('alwaysChannels')} && !${visible('cats')} && ${countShown('[data-needs="categories:free"]')} === 2 && /Just Chatting/.test(document.querySelector('[data-path="rules.ignoreCategories"]').value) && !document.querySelector('[data-path="rules.ignoreKeywords"]').value.includes('#shorts') && !${visible('leaks-none')} && ${countShown('#leaks > [data-needs], #playlist-rows > [data-needs]')} === 2 && ${countShown('#leaks > [data-needs="leaks:chapters"]')} === 1 && ${countShown('#leaks > [data-needs="leaks:thumbnailProgress"]')} === 1 && document.querySelectorAll('#progressBar option:not([hidden])').length === 4`), await evaluate(opt, `JSON.stringify({ ch: ${visible('alwaysChannels')}, cats: ${visible('cats')}, free: ${countShown('[data-needs="categories:free"]')}, leaks: ${countShown('#leaks > [data-needs], #playlist-rows > [data-needs]')}, bar: document.querySelectorAll('#progressBar option:not([hidden])').length, intro: document.getElementById('rules-intro').textContent, reset: document.getElementById('rules-reset').disabled, none: ${visible('leaks-none')} })`));
  check('theme: picking Twitch turns the page purple', await waitFor(opt, themed('twitch')), await evaluate(opt, accent()));
  await scopeTo('netflix');
  const shownNow = `JSON.stringify({ ch: ${visible('alwaysChannels')}, cats: ${visible('cats')}, bar: document.querySelectorAll('#progressBar option:not([hidden])').length, leaks: ${countShown('#leaks > [data-needs], #playlist-rows > [data-needs]')}, noStyles: ${countShown('[data-needs="!styles"]')}, elapsed: !!document.querySelector('[data-path="player.showElapsed"]')?.offsetParent })`;
  check('rules: Netflix has no channels or categories; our bar styles (it seeks through its player), stand-ins, no elapsed clock, the watched-bar and series-size leaks', await waitFor(opt, `!${visible('alwaysChannels')} && !${visible('cats')} && ${countShown('[data-needs^="categories"]')} === 0 && document.querySelectorAll('#progressBar option:not([hidden])').length === 4 && ${countShown('#leaks > [data-needs], #playlist-rows > [data-needs]')} === 3 && !!document.querySelector('[data-path="leaks.thumbnailProgress"]').offsetParent && ${countShown('[data-needs="!styles"]')} === 0 && !document.querySelector('[data-path="player.showElapsed"]')?.offsetParent && /films and series/.test(document.getElementById("rules-intro").textContent) && /trailer/.test(document.querySelector('[data-path="rules.ignoreKeywords"]').value)`), await evaluate(opt, shownNow));
  const leakWords = `JSON.stringify([...document.querySelectorAll('#leaks > [data-leak]'), ...document.querySelectorAll('#playlist-rows > [data-leak]')].filter(el => el.offsetParent).map(el => el.querySelector('strong').textContent))`;
  check('playlist hiding: a section of its own, "Series length hiding" on Netflix, not under Advanced', await evaluate(opt, `${visible('s-playlists')} && !document.getElementById('s-see').contains(document.getElementById('playlist-rows')) && document.getElementById('playlist-title').textContent === 'Series length hiding' && document.getElementById('playlist-nav').textContent === 'Series length hiding' && document.querySelector('#s-see h2').firstChild.textContent.trim() === 'Advanced Obfuscation Settings' && /Most changes here make the level Custom/.test(document.querySelector('#s-see > p.muted').textContent)`));
  check('leaks: in Netflix\'s words (seasons and episodes, not playlists)', await waitFor(opt, `${leakWords} === JSON.stringify(['Hide the watched bar on thumbnails', 'Hide the number of seasons', 'Upcoming episodes listed'])`), await evaluate(opt, leakWords));
  await scopeTo('prime');
  check('rules: Prime Video has our bar styles, stand-ins, its elapsed clock and the series-size leaks, in Netflix\'s words', await waitFor(opt, `!${visible('alwaysChannels')} && document.querySelectorAll('#progressBar option:not([hidden])').length === 4 && ${countShown('[data-needs="!styles"]')} === 0 && !!document.querySelector('[data-path="player.showElapsed"]')?.offsetParent && ${leakWords} === JSON.stringify(['Hide the watched bar on thumbnails', 'Hide the number of seasons', 'Upcoming episodes listed'])`), await evaluate(opt, shownNow) + ' ' + await evaluate(opt, leakWords));
  await scopeTo('netflix');
  check('options: Netflix has no Channels section or link', await evaluate(opt, `!${visible('s-channels')} && [...document.querySelectorAll('.toc[data-tab=sites] a')].filter(a => a.offsetParent).map(a => a.textContent).join() === 'Level,Advanced obfuscation,Series length hiding,Video type hiding'`));
  check('rules: Netflix starts with video type hiding off (every title hidden)', await evaluate(opt, `!document.getElementById('typeHiding').checked && document.getElementById('rules-body').classList.contains('always') && /every title is hidden/.test(document.getElementById('mode-help').textContent)`));
  await evaluate(opt, `document.getElementById('typeHiding').click()`);
  check('rules: turning it on for Netflix is saved for Netflix only', await waitFor(opt, `Obf.settings.load().then(s => s.siteRules.netflix.mode === 'auto' && s.siteRules.prime.mode === 'always') && !document.getElementById('rules-reset').disabled && !document.getElementById('rules-body').classList.contains('always') && document.getElementById('type-master').classList.contains('on')`));
  await evaluate(opt, `document.getElementById('rules-reset').click()`);
  check('rules: "Restore suggested rules" turns it off again on Netflix', await waitFor(opt, `Obf.settings.load().then(s => s.siteRules.netflix.mode === 'always') && document.getElementById('rules-reset').disabled && !document.getElementById('typeHiding').checked`));
  await scopeTo('youtube');
  check('playlist hiding: YouTube\'s is "Playlist hiding", with its switch on and both settings', await waitFor(opt, `${visible('s-playlists')} && document.getElementById('playlist-title').textContent === 'Playlist hiding' && document.getElementById('playlistHiding').checked && document.getElementById('playlist-master').classList.contains('on') && document.querySelectorAll('#playlist-rows > [data-leak]').length === 2 && !document.querySelector('#leaks [data-leak^="playlist"]') && !/pick "None"/.test(document.getElementById('playlist-rows').textContent)`));
  await evaluate(opt, `document.getElementById('playlistHiding').click()`);
  check('playlist hiding: off greys its settings, keeps them, and leaves the level alone', await waitFor(opt, `Obf.settings.load().then(s => s.perSite.youtube.leaks.playlists === false && s.perSite.youtube.leaks.playlistPosition === true) && document.getElementById('playlist-rows').classList.contains('off') && /^Off: playlists show as normal/.test(document.getElementById('playlist-help').textContent) && !!document.querySelector('#level-cards input:checked')`));
  await evaluate(opt, `document.getElementById('playlistHiding').click()`);
  await waitFor(opt, `Obf.settings.load().then(s => s.perSite.youtube.leaks.playlists === true)`);
  check('leaks: back on YouTube, in playlist words', await waitFor(opt, `${leakWords}.includes('"Hide playlist length"') && ${leakWords}.includes('"Upcoming videos listed in a playlist"')`), await evaluate(opt, leakWords));
  if (process.env.SHOTS) writeFileSync(join(process.env.SHOTS, 'options-sites.png'), await browser.screenshot(opt, { width: 1280, height: 900 }));
  // A link on a Websites section to a General one (none are written in at the moment).
  await evaluate(opt, `(() => { const a = document.createElement('a'); a.href = '#s-wording'; a.id = 'tmp-link'; document.getElementById('s-see').appendChild(a); a.click(); a.remove(); })()`);
  check('options: a link to the wording section opens General', await waitFor(opt, `document.body.dataset.view === 'general' && ${visible('s-wording')} && location.search === '?page=general'`));
  await evaluate(opt, `document.querySelector('#sites .site-link[aria-label="Settings for Twitch VODs"]').click()`);
  check('options: "Settings" next to a site opens Websites with that site picked', await waitFor(opt, `document.body.dataset.view === 'sites' && document.getElementById('scope').value === 'twitch' && location.search === '?site=twitch' && document.querySelector('[data-scope-chip]').textContent === 'Twitch VODs'`));
  await evaluate(opt, `document.getElementById('tab-general').click()`);
  check('options: the General tab goes back, in the usual colours', await waitFor(opt, `document.body.dataset.view === 'general' && ${visible('s-general')} && !document.documentElement.dataset.theme`));
  const forSite = await open(`chrome-extension://${extId}/src/ui/options.html?site=youtube`);
  check('options: opened for a site (the popup\'s gear), it starts on Websites', await waitFor(forSite, `document.body.dataset.view === 'sites' && document.getElementById('scope').value === 'youtube'`));
  await scopeTo('youtube');
  await evaluate(opt, `document.getElementById('tab-general').click()`);

  // A tweak makes it "Custom"; reset brings the level back.
  await evaluate(opt, `Obf.settings.updateFor('youtube', 'display.timeLeft', 'acts')`);
  check('custom: tweak shows the Custom note', await waitFor(opt, `!document.getElementById('custom-note').hidden && !document.querySelector('#level-cards input:checked')`));
  check('custom: the note opens the Level section and the four levels are greyed out', await waitFor(opt, `(() => { const n = document.getElementById('custom-note'); return n.previousElementSibling?.tagName === 'H2' && n.parentElement.id === 's-level' && document.getElementById('level-cards').classList.contains('custom') && getComputedStyle(document.querySelector('.level-card-face')).opacity === '0.5'; })()`));
  // 22s of 30s = 73% watched → still Act II (Act III starts at 75%).
  check('custom: acts readout in the player', await waitFor(s, `document.querySelector('.obf-time-info')?.textContent === ' / ~1 min · Act II'`), String(await clockText()));
  await evaluate(opt, `document.getElementById('custom-reset').click()`);
  check('custom: reset returns to Rounding', await waitFor(opt, `document.querySelector('#level-cards input:checked')?.value === 'peek' && !document.getElementById('level-cards').classList.contains('custom')`));

  // Raw JSON editor round-trip.
  await evaluate(opt, `(() => { const t = document.getElementById('json'); const j = JSON.parse(t.value); j.display.durationLabels = [{ max: null, label: 'Some length' }]; j.bogus = 1; t.value = JSON.stringify(j); t.dispatchEvent(new Event('input')); document.getElementById('json-apply').click(); })()`);
  await waitFor(opt, `document.getElementById('json-status').textContent.startsWith('Applied')`);
  await pickLevel('vague');
  check('json editor: custom wording reaches the page', await waitFor(s, `document.querySelector('#item-protect .obf-badge')?.getAttribute('data-label') === 'Some length'`), String(await badge('#item-protect')));
  check('json editor: unknown keys dropped', (await evaluate(opt, `Obf.settings.load().then(s => 'bogus' in s)`)) === false);
  await evaluate(opt, `Obf.settings.update('display.durationLabels', Obf.settings.DEFAULTS.display.durationLabels)`);

  await pickLevel('blackout');
  check('back to blackout: stand-in badges removed (playlists say "Playlist")', await waitFor(s, `!document.querySelector('.obf-badge:not([data-style=playlist])') && document.querySelector('#item-playlist .obf-badge')?.getAttribute('data-label') === 'Playlist'`));
  check('back to blackout: stand-in clock hidden', await waitFor(s, `(() => { const el = document.querySelector('.obf-time-info'); return !el || el.hidden && getComputedStyle(el).display === 'none'; })()`));

  // --- Switch to Auto mode, then open a tutorial ---
  await evaluate(opt, `Obf.settings.updateFor('youtube', 'rules.mode', 'auto')`);

  await new Promise((r) => setTimeout(r, 300));
  check('auto: "Episode 4" video stays protected', await evaluate(s, `document.documentElement.classList.contains('obf-protect')`));

  // The category decides first; a baking tutorial is filed under Howto & Style (Off).
  s = await open(`${ORIGIN}/watch?v=def456ghijk&cat=${encodeURIComponent('Howto & Style')}&title=${encodeURIComponent('How to bake bread')}`);
  check('auto: tutorial is NOT protected', await waitFor(s, `!document.documentElement.classList.contains('obf-pending') && !document.documentElement.classList.contains('obf-protect') && !!document.querySelector('.new-badge[data-obf-dur]')`));
  check('auto: duration visible again', (await evaluate(s, css('.ytp-time-duration', 'display'))) !== 'none');
  check('auto: no fake track or buttons', !(await evaluate(s, `!!document.querySelector('.obf-track, .obf-skip-group')`)));
  check('auto: "highlights" thumbnail still hidden', (await evaluate(s, `document.querySelector('#item-protect').dataset.obfItem`)) === 'protect');
  check('auto: "how to" thumbnail revealed', (await evaluate(s, css('.new-badge', 'opacity'))) === '1');
  // Title words and categories hide at a level of their own: "highlights" is on the Blackout
  // list, whatever YouTube's level; a title no word matches goes by YouTube's level.
  check('auto: the "highlights" thumbnail is at Blackout, the plain one at the site\'s level', await waitFor(s, `document.querySelector('#item-protect').dataset.obfLevel === 'blackout' && !document.querySelector('#item-plain').dataset.obfLevel && document.querySelector('#item-plain').dataset.obfItem === 'protect'`));

  const pop = await open(`chrome-extension://${extId}/src/ui/popup.html`);
  check('popup renders', await waitFor(pop, `!!document.querySelector('#levels input')`));
  // Off a video site there's no level to pick (each site has its own): just a note.
  check('popup off a video site: no level or example, a note to open a site', await waitFor(pop, `document.body.classList.contains('nosite') && !document.querySelector('.level').getClientRects().length && !document.querySelector('.preview').getClientRects().length && !document.getElementById('unsupported').hidden && document.body.getBoundingClientRect().width <= 330`));
  // The level tests run as if on a Twitch tab (still on its defaults).
  await evaluate(pop, `tabSite = 'twitch'; render()`);
  check('popup: Off then three levels, Blackout picked', await waitFor(pop, `[...document.querySelectorAll('#levels input')].map(i => i.value).join() === 'off,peek,vague,blackout' && document.querySelector('#levels input:checked')?.value === 'blackout'`));
  check('popup: no description block, the explanation is a tooltip', await evaluate(pop, `!document.getElementById('level-desc') && !document.querySelector('.level-info') && document.querySelector('#levels label').title.includes('Nothing hidden')`));
  const frames = () => evaluate(pop, `[...document.querySelectorAll('#preview-frames .frame .mini-clock')].map(c => c.textContent).join(' | ')`);
  check('popup: preview is three thumbnails and three still frames', await evaluate(pop, `document.querySelectorAll('#preview-thumbs .thumb').length === 3 && document.querySelectorAll('#preview-frames .frame').length === 3`) && (await frames()) === '1:26 | 11:54 | 22:07', await frames());
  check('popup: Decoy switch disabled at Blackout', await evaluate(pop, `document.getElementById('decoy').disabled`));
  // No hint text in the rows: an "i" each, whose tooltip explains (and says why it's greyed out).
  check('popup: switch rows have no hint text, just a name and an "i"', await evaluate(pop, `[...document.querySelectorAll('.extra-text')].every(t => !t.querySelector('.small') && t.querySelectorAll('.info').length === 1) && document.querySelectorAll('.level .extra-row').length === 4 && document.querySelectorAll('.extra-row').length === 6`));
  check('popup: the "i" tooltip explains the row, and why it is greyed out', await evaluate(pop, `(() => { const i = document.querySelector('.info[data-tip="decoy-row"]'); i.dispatchEvent(new PointerEvent('pointerenter')); const t = document.getElementById('tip'); const ok = !t.hidden && t.textContent.includes('believable but wrong') && t.textContent.includes('Nothing to do at this level'); i.dispatchEvent(new PointerEvent('pointerleave')); return ok && t.hidden; })()`));
  check('popup: clicking an "i" does not flip its switch', await evaluate(pop, `(() => { const before = document.getElementById('colorCode').checked; document.querySelector('.info[data-tip="color-row"]').click(); const same = document.getElementById('colorCode').checked === before && !document.getElementById('tip').hidden; document.getElementById('tip').hidden = true; return same; })()`));
  await evaluate(pop, `document.querySelector('#levels input[value=vague]').click()`);
  check('popup: picking a level updates the preview', await waitFor(pop, `document.querySelector('#preview-thumbs .thumb-badge')?.textContent === 'Short' && document.querySelector('#levels input:checked')?.value === 'vague'`));
  const vagueFrames = await frames();
  check('popup: frames show early, midway and late', vagueFrames === '1:26 / Long · Under an hour | 11:54 / Long · Some time left | 22:07 / Long · Nearly there', vagueFrames);
  await new Promise((r) => setTimeout(r, 500));
  check('popup: frames are stills (no running clock)', (await frames()) === vagueFrames, await frames());
  // Twitch has no playlists: no Playlist hiding row there.
  check('popup: left column has Time left, Colour coding, Subversion, then Progress bar (no playlists on Twitch)', await evaluate(pop, `[...document.querySelectorAll('.extras .extra-row')].filter(r => !r.hidden).map(r => r.querySelector('strong').textContent).join() === 'Time left,Colour coding,Subversion,Progress bar' && document.getElementById('playlist-row').hidden`));
  check('popup: no heading, "less → more" or subtitle', await evaluate(pop, `!document.getElementById('level-heading') && !/less → more|Spoiler-free/.test(document.body.innerText)`));
  await evaluate(pop, `document.getElementById('showTimeLeft').click()`);
  check('popup: Time left switch drops time left from the frames and keeps the level', await waitFor(pop, `[...document.querySelectorAll('#preview-frames .mini-clock')].map(c => c.textContent).join(' | ') === '1:26 / Long | 11:54 / Long | 22:07 / Long' && document.querySelector('#levels input:checked')?.value === 'vague' && !document.getElementById('timeleft-row').classList.contains('on')`), await frames());
  await evaluate(pop, `document.getElementById('showTimeLeft').click()`);
  await waitFor(pop, `document.getElementById('showTimeLeft').checked`);
  await evaluate(pop, `document.getElementById('colorCode').click()`);
  check('popup: colour switch tints the example and keeps the level', await waitFor(pop, `document.getElementById('color-row').classList.contains('on') && document.querySelector('#levels input:checked')?.value === 'vague' && getComputedStyle(document.querySelector('#preview-thumbs .thumb-badge')).backgroundColor === 'rgb(187, 247, 208)' && document.querySelectorAll('#preview-frames .pill').length === 6`), await evaluate(pop, `getComputedStyle(document.querySelector('#preview-thumbs .thumb-badge')).backgroundColor + ' pills:' + document.querySelectorAll('#preview-frames .pill').length`));
  check('popup: colour reaches the stored settings, for Twitch', await evaluate(pop, `Obf.settings.load().then(s => s.perSite.twitch.display.colorCode === true && s.perSite.twitch.preset === 'vague')`));
  // Off from the popup: the picker stays usable, everything else is parked.
  await evaluate(pop, `document.querySelector('#levels input[value=off]').click()`);
  check('popup: Off switches Twitch off and parks the switches', await waitFor(pop, `document.querySelector('#levels input:checked')?.value === 'off' && document.getElementById('decoy').disabled && document.getElementById('colorCode').disabled`) && (await evaluate(pop, `Obf.settings.load().then(s => s.sites.twitch === false && s.enabled === true && s.perSite.twitch.preset === 'vague' && s.perSite.twitch.display.colorCode === true)`)));
  check('popup: Off shows the site as normal in the example', (await frames()) === '1:26 / 23:47 | 11:54 / 23:47 | 22:07 / 23:47' && (await evaluate(pop, `document.querySelector('#preview-thumbs .thumb-badge').textContent`)) === '4:12', await frames());
  check('popup: the level picker still works while off', await evaluate(pop, `getComputedStyle(document.getElementById('levels')).pointerEvents !== 'none' && document.getElementById('progressBar').disabled`));
  await evaluate(pop, `document.querySelector('#levels input[value=vague]').click()`);
  check('popup: picking a level switches back on, colour still set', await waitFor(pop, `document.querySelector('#levels input:checked')?.value === 'vague' && document.getElementById('colorCode').checked`) && (await evaluate(pop, `Obf.settings.load().then(s => s.sites.twitch === true)`)));
  await evaluate(pop, `document.getElementById('decoy').click()`);
  check('popup: Decoy switch works on Vague and keeps the level', await waitFor(pop, `Obf.settings.load().then(s => s.perSite.twitch.display.decoy === true && s.perSite.twitch.preset === 'vague') && document.querySelector('#levels input:checked')?.value === 'vague' && document.getElementById('decoy-row').classList.contains('on')`));

  // --- Per site: on a YouTube tab the popup shows and changes YouTube's own level ---
  await evaluate(pop, `tabSite = null; render()`);
  check('popup off a video site: the note says to open a site, nothing else', await evaluate(pop, `!document.getElementById('unsupported').hidden && document.getElementById('video').hidden && document.getElementById('channel-rule').hidden && document.getElementById('scope-note').textContent === ''`));
  check('popup: settings is a gear button', await evaluate(pop, `(() => { const b = document.getElementById('open-options'); return !!b.querySelector('svg') && b.textContent.trim() === '' && b.getAttribute('aria-label') === 'All settings'; })()`));
  // A pretend YouTube tab: the popup's own refreshes get the same state back.
  const ytTab = `askTab = async () => state; state = { site: 'youtube', siteOn: true, revealed: false,
    meta: { videoId: 'x', title: 'Pokemon Adventures: Red Chapter - Part 3 - Attack on the very long title that keeps going', channel: 'A Channel With A Fairly Long Name', channelId: 'UCx' },
    decision: { protect: true, reason: 'Title contains "part"' }, thumbnail: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg', avatar: 'http://example.com/not-https.png' }; render();`;
  await evaluate(pop, ytTab);
  const ytLevel = await evaluate(opt, `Obf.settings.load().then(s => s.perSite.youtube.preset)`);
  check('popup on YouTube: shows YouTube\'s level, not Twitch\'s', await waitFor(pop, `document.querySelector('#levels input:checked')?.value === '${ytLevel}' && document.getElementById('scope-note').textContent === 'Settings saved for YouTube'`), `${ytLevel} vs ${await evaluate(pop, `document.querySelector('#levels input:checked')?.value`)}`);
  await evaluate(pop, `document.querySelector('#levels input[value=peek]').click()`);
  check('popup on YouTube: picking Rounding saves it for YouTube only', await waitFor(pop, `Obf.settings.load().then(s => s.perSite.youtube.preset === 'peek' && s.perSite.twitch.preset === 'vague')`));
  check('popup on YouTube: the YouTube page switches to Rounding', await waitFor(s, `document.querySelector('#item-plain .obf-badge')?.getAttribute('data-label') === '~15 min'`), String(await badge('#item-plain')));

  // Worst case for height: a video with a long title and channel, plus the "Custom" note.
  await new Promise((r) => setTimeout(r, 500)); // let the Rounding click's own refresh land first
  await evaluate(pop, ytTab);
  await evaluate(pop, `Obf.settings.updateFor('youtube', 'display.timeLeft', 'acts')`);
  await waitFor(pop, `!document.getElementById('custom-note').hidden`);
  check('popup: the Custom note has an Edit link before Reset, and the four levels are greyed out', await waitFor(pop, `(() => { const e = document.getElementById('custom-edit'); return e?.textContent === 'Edit' && e.nextElementSibling?.id === 'custom-reset' && e.getClientRects().length > 0 && document.getElementById('levels').classList.contains('custom') && getComputedStyle(document.querySelector('.level-face')).opacity === '0.5'; })()`));
  const size = await evaluate(pop, `(() => { const r = document.body.getBoundingClientRect(); return { w: Math.ceil(r.width), h: Math.ceil(r.height), overflowX: document.body.scrollWidth > document.body.clientWidth }; })()`);
  // Browser popups are at most 800 × 600; stay well inside so nothing scrolls.
  // Nothing pokes out of its card (a long title or a wide control used to push past the edge).
  const poking = await evaluate(pop, `[...document.querySelectorAll('.card *')].filter(e => e.getClientRects().length && e.getBoundingClientRect().right > e.closest('.card').getBoundingClientRect().right - 1).map(e => e.id || e.className)`);
  check('popup: nothing sticks out of its card', poking.length === 0, JSON.stringify(poking));
  check('popup: everything fits in one view (no scrolling)', size.w <= 800 && size.h <= 600 && !size.overflowX, JSON.stringify(size));
  check('popup: channel rule is one compact control', await evaluate(pop, `!document.getElementById('channel-rule').hidden && document.querySelector('input[name=channel]:checked')?.value === 'rules'`));
  check('popup: "This video" card shows the video and whether it is hidden (why: on hover)', await evaluate(pop, `(() => { const t = (id) => document.getElementById(id).textContent;
    return t('video-head') === 'This video' && !document.getElementById('reason') && t('video-title').startsWith('Pokemon') && t('status') === 'Length hidden' && document.getElementById('status').title === 'Title contains "part"' && !document.getElementById('reveal').hidden; })()`),
    await evaluate(pop, `document.getElementById('video-card').innerText`));
  check('popup: "This channel" card names the channel and explains its choice', await evaluate(pop, `document.getElementById('channel-name').textContent === 'A Channel With A Fairly Long Name' && document.getElementById('channel-help').textContent === 'This channel uses website rules' && document.querySelector('input[name=channel][value=rules] + span').textContent === 'Site rules'`),
    await evaluate(pop, `document.getElementById('channel-rule').innerText`));
  check('popup: no separate site switch (Off on the left does that)', await evaluate(pop, `!document.getElementById('site-enabled')`));
  await evaluate(pop, `(() => { const b = document.getElementById('progressBar'); b.value = 'off'; b.dispatchEvent(new Event('change')); })()`);
  check('popup: progress bar "Off" is saved for YouTube', await waitFor(pop, `Obf.settings.load().then(s => s.perSite.youtube.player.progressBar === 'off') && !document.getElementById('bar-row').classList.contains('on')`));
  await evaluate(pop, `(() => { const b = document.getElementById('progressBar'); b.value = 'native'; b.dispatchEvent(new Event('change')); })()`);
  check('popup: picking a bar style saves it', await waitFor(pop, `Obf.settings.load().then(s => s.perSite.youtube.player.progressBar === 'native') && document.getElementById('bar-row').classList.contains('on') && document.getElementById('progressBar').value === 'native'`));
  // Try a level, then put the settings back as they were for the checks below.
  await evaluate(pop, `Obf.settings.load().then(s => { window.__beforeLevel = s; })`);
  await evaluate(pop, `document.querySelector('#levels input[value=vague]').click()`);
  check('popup: picking a level keeps the bar style', await waitFor(pop, `Obf.settings.load().then(s => s.perSite.youtube.preset === 'vague' && s.perSite.youtube.player.progressBar === 'native') && document.getElementById('progressBar').value === 'native'`));
  await evaluate(pop, `Obf.settings.save(window.__beforeLevel).then(() => refreshState())`);
  check('popup: "Video type hiding" sits on top of the right column, on (YouTube\'s default)', await evaluate(pop, `(() => { const row = document.getElementById('type-row'); const cols = document.querySelectorAll('#main > .col'); return !row.hidden && cols[1].firstElementChild === row && document.getElementById('typeHiding').checked && row.classList.contains('on') && !!row.querySelector('.info'); })()`));
  await evaluate(pop, `document.getElementById('typeHiding').click()`);
  check('popup: a gear on the video type hiding row goes to its settings', await evaluate(pop, `!!document.querySelector('#type-row #type-settings svg') && document.getElementById('type-settings').getAttribute('aria-label') === 'Video type hiding settings'`));
  check('popup: turning video type hiding off saves "every video" for YouTube', await waitFor(pop, `Obf.settings.load().then(s => s.siteRules.youtube.mode === 'always') && !document.getElementById('type-row').classList.contains('on')`));
  await evaluate(pop, `document.getElementById('typeHiding').click()`);
  await waitFor(pop, `Obf.settings.load().then(s => s.siteRules.youtube.mode !== 'always')`);
  // Playlist hiding: under the example, its own switch (picking a level leaves it alone).
  check('popup: "Playlist hiding" sits under the example, on, with an "i" and a gear', await evaluate(pop, `(() => { const row = document.getElementById('playlist-row'); return !row.hidden && row.previousElementSibling.classList.contains('preview') && row.parentElement.lastElementChild === row && document.getElementById('playlistHiding').checked && row.classList.contains('on') && !!row.querySelector('.info') && !!row.querySelector('#playlist-settings svg'); })()`));
  const levelNow = await evaluate(pop, `document.querySelector('#levels input:checked')?.value || 'custom'`);
  await evaluate(pop, `document.getElementById('playlistHiding').click()`);
  check('popup: turning Playlist hiding off saves it for YouTube and keeps the level', await waitFor(pop, `Obf.settings.load().then(s => s.perSite.youtube.leaks.playlists === false) && !document.getElementById('playlist-row').classList.contains('on') && (document.querySelector('#levels input:checked')?.value || 'custom') === '${levelNow}'`),
    await evaluate(pop, `Obf.settings.load().then(s => JSON.stringify({ pl: s.perSite.youtube && s.perSite.youtube.leaks.playlists, on: document.getElementById('playlist-row').className, lvl: document.querySelector('#levels input:checked')?.value, was: '${levelNow}', disabled: document.getElementById('playlistHiding').disabled, state: document.getElementById('playlist-row').dataset.state }))`));
  await evaluate(pop, `document.getElementById('playlistHiding').click()`);
  await waitFor(pop, `Obf.settings.load().then(s => s.perSite.youtube.leaks.playlists === true)`);
  check('popup: the reveal button is short, with an eye (the full wording on hover)', await evaluate(pop, `(() => { const b = document.getElementById('reveal'); return b.textContent === 'Show length' && !!b.querySelector('svg') && b.title === 'Show the length of this video only' && b.getBoundingClientRect().width < 140; })()`), await evaluate(pop, `document.getElementById('reveal').outerHTML.slice(0, 200)`));
  check('popup: quick settings are gone; the progress bar sits in the left column', await evaluate(pop, `!document.querySelector('.quick') && !document.querySelector('input[name=mode]') && document.getElementById('bar-row').closest('.col') === document.querySelector('#main > .col')`));
  check('popup: thumbnail and creator picture are asked for, https only', await evaluate(pop, `document.getElementById('video-thumb').dataset.src === 'https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg' && document.getElementById('channel-avatar').dataset.src === ''`));
  // The content script hands over the thumbnail (from the video id) for the popup to show.
  const tabState = await evaluate(pop, `chrome.tabs.query({}).then(async (tabs) => { for (const t of tabs) { try { const r = await chrome.tabs.sendMessage(t.id, { type: 'obf:state' }, { frameId: 0 }); if (r && r.meta && r.meta.videoId === 'def456ghijk') return { thumbnail: r.thumbnail, avatar: r.avatar }; } catch (_) {} } return null; })`);
  check('content script: state includes the video thumbnail', tabState && tabState.thumbnail === 'https://i.ytimg.com/vi/def456ghijk/mqdefault.jpg' && tabState.avatar === null, JSON.stringify(tabState));

  // --- Custom rules for a channel: its own level ---
  const chanCheck = (v) => `document.querySelector('input[name=channel]:checked')?.value === '${v}'`;
  await evaluate(pop, `document.querySelector('input[name=channel][value=custom]').click()`);
  check('popup: "Custom rules" saves the channel at the site\'s level and shows the level picker', await waitFor(pop, `Obf.settings.load().then(s => { const e = s.siteRules.youtube.alwaysChannels.find(e => e.id === 'UCx'); return !!e && e.level === s.perSite.youtube.preset; }) && ${chanCheck('custom')} && !document.getElementById('channel-levels').hidden`),
    await evaluate(pop, `Obf.settings.load().then(s => JSON.stringify(s.siteRules.youtube.alwaysChannels))`));
  await evaluate(pop, `document.querySelector('input[name=channel-level][value=vague]').click()`);
  check('popup: picking Vague for the channel saves it', await waitFor(pop, `Obf.settings.load().then(s => s.siteRules.youtube.alwaysChannels.find(e => e.id === 'UCx')?.level === 'vague') && document.querySelector('input[name=channel-level]:checked')?.value === 'vague' && document.getElementById('channel-help').textContent === 'Every video hidden, at Vague'`),
    await evaluate(pop, `document.getElementById('channel-help').textContent`));
  if (process.env.SHOTS) writeFileSync(join(process.env.SHOTS, 'popup-custom.png'), await browser.screenshot(pop, { width: 620, height: 520 }));
  await evaluate(pop, `document.querySelector('input[name=channel][value=rules]').click()`);
  check('popup: back to "Site rules" forgets the channel', await waitFor(pop, `Obf.settings.load().then(s => !s.siteRules.youtube.alwaysChannels.some(e => e.id === 'UCx')) && document.getElementById('channel-levels').hidden`));
  // On the page: the watched video's channel at Vague, while YouTube itself stays at Rounding.
  const peekClock = await clockText();
  await evaluate(pop, `Obf.settings.updateFor('youtube', 'rules.alwaysChannels', [{ id: 'UCstory', name: 'Story Channel', level: 'vague' }])`);
  check('channel level: the player follows the channel\'s level (Vague)', await waitFor(s, `/^ \\/ (Short|Medium|Long|Very long)/.test(document.querySelector('.obf-time-info')?.textContent || '')`), `${peekClock} → ${await clockText()}`);
  check('channel level: other channels\' thumbnails stay at the site\'s level (Rounding)', (await badge('#item-plain')) === '~15 min', String(await badge('#item-plain')));
  await evaluate(pop, `Obf.settings.updateFor('youtube', 'rules.alwaysChannels', [{ name: 'Sports Channel', level: 'vague' }])`);
  check('channel level: that channel\'s thumbnails follow its level', await waitFor(s, `document.querySelector('#item-protect .obf-badge')?.getAttribute('data-label') === 'Medium'`), String(await badge('#item-protect')));
  check('channel level: …and "How to bake bread" is back to site rules (shown: Howto & Style is Off)', await waitFor(s, `!document.documentElement.classList.contains('obf-protect')`), String(await clockText()));
  await evaluate(pop, `Obf.settings.updateFor('youtube', 'rules.alwaysChannels', [{ name: 'Sports Channel', level: 'blackout' }])`);
  check('channel level: Blackout for a channel removes its badges', await waitFor(s, `!document.querySelector('#item-protect .obf-badge') && getComputedStyle(document.querySelector('#item-protect ytd-thumbnail-overlay-time-status-renderer')).opacity === '0'`));

  // --- Off on YouTube: channels with custom rules are still hidden, the rest is left alone ---
  await evaluate(pop, `Obf.settings.updateFor('youtube', 'rules.alwaysChannels', [{ name: 'Sports Channel', level: 'vague' }, { id: 'UCstory', name: 'Story Channel', level: 'blackout' }])`);
  await evaluate(pop, `Obf.settings.update('sites.youtube', false)`);
  const opacity = (sel) => `getComputedStyle(document.querySelector('${sel}')).opacity`;
  check('off + custom rules: that channel\'s thumbnail still reads its level ("Medium")', await waitFor(s, `!document.documentElement.classList.contains('obf-on') && document.documentElement.classList.contains('obf-own') && document.querySelector('#item-protect .obf-badge')?.getAttribute('data-label') === 'Medium' && ${opacity('#item-protect ytd-thumbnail-overlay-time-status-renderer')} === '0'`),
    String(await badge('#item-protect')));
  check('off + custom rules: other channels show their real lengths and playlist sizes', await waitFor(s, `${opacity('#item-reveal [data-obf-dur]')} === '1' && ${opacity('#item-playlist yt-thumbnail-badge-view-model')} === '1' && !document.querySelector('#item-reveal .obf-badge, #item-playlist .obf-badge') && !document.querySelector('[data-obf-line]')`));
  check('off + custom rules: the video of a Blackout channel is still hidden in the player', await waitFor(s, `document.documentElement.classList.contains('obf-protect') && getComputedStyle(document.querySelector('.ytp-time-duration')).display === 'none'`), String(await clockText()));
  await evaluate(pop, `render()`);
  check('off + custom rules: the popup\'s channel cards stay usable', await evaluate(pop, `document.getElementById('main').classList.contains('off') && getComputedStyle(document.getElementById('channel-rule')).pointerEvents !== 'none' && getComputedStyle(document.getElementById('channels-card')).opacity === '1'`));
  await evaluate(pop, `Obf.settings.update('enabled', false)`);
  check('master switch off: custom rules are put aside too', await waitFor(s, `!document.documentElement.classList.contains('obf-own') && !document.documentElement.classList.contains('obf-protect') && !document.querySelector('.obf-badge') && ${opacity('#item-protect ytd-thumbnail-overlay-time-status-renderer')} === '1'`));
  await evaluate(pop, `render()`);
  check('master switch off: the popup\'s channel cards are greyed out', await evaluate(pop, `getComputedStyle(document.getElementById('channels-card')).opacity === '0.5'`));
  await evaluate(pop, `Obf.settings.update('enabled', true)`);
  await evaluate(pop, `Obf.settings.updateFor('youtube', 'rules.alwaysChannels', [])`);
  check('off, no custom rules: nothing hidden at all', await waitFor(s, `!document.documentElement.classList.contains('obf-own') && !document.documentElement.classList.contains('obf-protect') && !document.querySelector('.obf-badge') && ${opacity('#item-protect ytd-thumbnail-overlay-time-status-renderer')} === '1'`));
  await evaluate(pop, `Obf.settings.update('sites.youtube', true)`);
  await waitFor(s, `document.documentElement.classList.contains('obf-on')`);
  // Settings page: each channel with custom rules has a level picker.
  await evaluate(opt, `Obf.settings.updateFor('youtube', 'rules.alwaysChannels', [{ name: '@Chan', level: 'peek' }])`);
  check('options: a channel with custom rules shows its level', await waitFor(opt, `document.querySelector('#alwaysChannels .chip-level')?.value === 'peek' && /Channels with custom rules/.test(document.getElementById('s-channels').textContent) && !document.getElementById('s-rules').contains(document.getElementById('alwaysChannels'))`));
  await evaluate(opt, `(() => { const sel = document.querySelector('#alwaysChannels .chip-level'); sel.value = ''; sel.dispatchEvent(new Event('change')); })()`);
  check('options: "Site\'s level" clears the channel\'s own level', await waitFor(opt, `Obf.settings.load().then(s => s.siteRules.youtube.alwaysChannels.length === 1 && !('level' in s.siteRules.youtube.alwaysChannels[0]))`));
  await evaluate(opt, `Obf.settings.updateFor('youtube', 'rules.alwaysChannels', [])`);

  // SHOTS=/some/dir npm run smoke → PNGs of the popup and options page for eyeballing.
  if (process.env.SHOTS) {
    writeFileSync(join(process.env.SHOTS, 'popup.png'), await browser.screenshot(pop, { width: size.w, height: size.h }));
    writeFileSync(join(process.env.SHOTS, 'options.png'), await browser.screenshot(opt, { width: 1200, height: 900, fullPage: true }));
  }

  // --- Pages with many videos (home, search, a channel): every channel on screen, each with a rule ---
  await evaluate(pop, `Obf.settings.updateFor('youtube', 'rules.neverChannels', [])`);
  const home = await open(`${ORIGIN}/`);
  await waitFor(home, `document.documentElement.classList.contains('obf-on')`);
  await evaluate(home, `document.getElementById('item-protect').scrollIntoView({ block: 'center' })`);
  const tabOf = (url) => evaluate(pop, `chrome.tabs.query({}).then(ts => ts.find(t => t.url === '${url}')?.id ?? null)`);
  // Point the popup at a tab, as if it had been opened there.
  const popupOn = async (id) => evaluate(pop, `(async () => { tabId = ${id}; askTab = (type) => chrome.tabs.sendMessage(tabId, { type }, { frameId: 0 }).catch(() => null); await refreshState(); connectChannels(); })()`);
  await popupOn(await tabOf(`${ORIGIN}/`));
  const rows = () => evaluate(pop, `[...document.querySelectorAll('#channel-list .ch-row')].map(li => li.querySelector('.ch-name').textContent + '=' + li.querySelector('select').value).join(', ')`);
  check('channels on screen: the popup lists them instead of a video', await waitFor(pop, `!document.getElementById('channels-card').hidden && document.getElementById('video-card').hidden && document.getElementById('channel-rule').hidden`) && (await rows()) === 'Sports Channel=rules, DIY Channel=rules', await rows());
  check('channels on screen: count in the heading, videos per channel on hover', await evaluate(pop, `document.getElementById('channels-count').textContent === '2' && document.querySelector('#channel-list .ch-name').title === 'Sports Channel · @sports · 3 videos on screen'`),
    await evaluate(pop, `document.getElementById('channels-head').textContent + ' | ' + document.querySelector('#channel-list .ch-name')?.title`));
  const pick = (i, value) => evaluate(pop, `(() => { const sel = document.querySelectorAll('#channel-list .ch-row select')[${i}]; sel.value = '${value}'; sel.dispatchEvent(new Event('change')); })()`);
  await pick(0, 'custom:vague');
  check('channels on screen: "Custom: Vague" saves the channel with its handle', await waitFor(pop, `Obf.settings.load().then(s => s.siteRules.youtube.alwaysChannels.some(e => e.name === 'Sports Channel' && e.handle === '@sports' && e.level === 'vague')) && document.querySelector('#channel-list .ch-row').dataset.rule === 'custom'`),
    await evaluate(pop, `Obf.settings.load().then(s => JSON.stringify(s.siteRules.youtube.alwaysChannels))`));
  check('channels on screen: that channel\'s thumbnails follow its level', await waitFor(home, `document.querySelector('#item-protect .obf-badge')?.getAttribute('data-label') === 'Medium'`), String(await evaluate(home, `document.querySelector('#item-protect .obf-badge')?.getAttribute('data-label') ?? null`)));
  await pick(1, 'never');
  check('channels on screen: "Never hide" for another', await waitFor(pop, `Obf.settings.load().then(s => s.siteRules.youtube.neverChannels.some(e => e.name === 'DIY Channel'))`) && (await rows()) === 'Sports Channel=custom:vague, DIY Channel=never', await rows());
  if (process.env.SHOTS) writeFileSync(join(process.env.SHOTS, 'popup-channels.png'), await browser.screenshot(pop, { width: 620, height: 520 }));
  // Live while the popup is open: scroll the videos away, then back.
  await evaluate(home, `document.body.style.paddingBottom = '3000px'; window.scrollTo(0, document.body.scrollHeight)`);
  check('channels on screen: scrolling past them empties the list', await waitFor(pop, `!document.getElementById('channels-empty').hidden && !document.querySelector('#channel-list .ch-row')`), await rows());
  await evaluate(home, `document.getElementById('item-reveal').scrollIntoView({ block: 'center' })`);
  check('channels on screen: scrolling back brings them back', await waitFor(pop, `document.querySelectorAll('#channel-list .ch-row').length === 2`), await rows());
  await pick(0, 'rules');
  check('channels on screen: back to "Site rules" forgets the channel', await waitFor(pop, `Obf.settings.load().then(s => !s.siteRules.youtube.alwaysChannels.length)`) && (await rows()) === 'Sports Channel=rules, DIY Channel=never', await rows());
  // A channel's own page: that channel comes first (its cards don't name it).
  const chan = await open(`${ORIGIN}/@story/videos`);
  await waitFor(chan, `document.documentElement.classList.contains('obf-on')`);
  await popupOn(await tabOf(`${ORIGIN}/@story/videos`));
  check('channels on screen: a channel page lists its own channel first', await waitFor(pop, `document.querySelector('#channel-list .ch-name')?.textContent === '@story'`), await rows());
  await pick(0, 'custom:blackout');
  check('channels on screen: rules set there are saved by handle', await waitFor(pop, `Obf.settings.load().then(s => s.siteRules.youtube.alwaysChannels.some(e => e.handle === '@story' && e.level === 'blackout'))`));
  await evaluate(pop, `Obf.settings.updateFor('youtube', 'rules.alwaysChannels', [])`);

  // --- A playlist page: one series, listed up to a little past where you are ---
  // Its parts are called "Part 1", "Part 2", …, on the Blackout list; these checks go by the
  // level, so every video follows YouTube's level here (video type hiding off).
  await evaluate(pop, `Obf.settings.updateFor('youtube', 'rules.mode', 'always')`);
  const plUrl = `${ORIGIN}/playlist?list=PLseries`;
  const plp = await open(plUrl);
  await waitFor(plp, `document.documentElement.classList.contains('obf-on')`);
  await pickLevel('blackout');
  const parts = () => evaluate(plp, `[...document.querySelectorAll('yt-lockup-view-model')].filter(r => r.offsetParent).map(r => r.id.slice(4)).join(',')`);
  check('playlist page: Blackout lists up to the part you\'re on (3, half watched)', await waitFor(plp, `[...document.querySelectorAll('yt-lockup-view-model')].filter(r => r.offsetParent).length === 3`) && (await parts()) === '1,2,3', await parts());
  check('playlist page: says later videos are hidden, with a button for more', await evaluate(plp, `(() => { const n = document.querySelector('#pl-page #contents + .obf-later[data-kind=page]'); return !!n && /Later videos hidden by Obfuscator/.test(n.textContent) && n.querySelector('button')?.textContent === 'Show the next 3' && n.getBoundingClientRect().height > 0; })()`));
  check('playlist page: "12 videos" in the header is hidden', await evaluate(plp, `getComputedStyle(document.getElementById('pl-count')).display === 'none' && getComputedStyle(document.querySelector('#pl-page .ytContentMetadataViewModelDelimiter')).display === 'none'`));
  // How many more it lists is the playlist's own setting, whatever the level.
  await pickLevel('vague');
  await new Promise((r) => setTimeout(r, 300));
  check('playlist page: a level leaves the playlist settings alone (Vague still lists none past part 3)', (await parts()) === '1,2,3', await parts());
  await evaluate(opt, asYT(`s.leaks.playlistUpcoming = 3`));
  check('playlist page: "Next 3" lists 3 more', await waitFor(plp, `[...document.querySelectorAll('yt-lockup-view-model')].filter(r => r.offsetParent).length === 6`) && (await parts()) === '1,2,3,4,5,6', await parts());
  const showMore = () => evaluate(plp, `document.querySelector('.obf-later[data-kind=page] button').click()`);
  await showMore();
  check('playlist page: "Show the next 3" lists 3 more', await waitFor(plp, `[...document.querySelectorAll('yt-lockup-view-model')].filter(r => r.offsetParent).length === 9`), await parts());
  await showMore();
  check('…and 3 more again', await waitFor(plp, `[...document.querySelectorAll('yt-lockup-view-model')].filter(r => r.offsetParent).length === 12`), await parts());
  await send('Page.reload', {}, plp);
  await waitFor(plp, `document.documentElement.classList.contains('obf-on') && !!document.querySelector('.obf-later[data-kind=page]')`);
  check('…until the page is reloaded', await waitFor(plp, `[...document.querySelectorAll('yt-lockup-view-model')].filter(r => r.offsetParent).length === 6`), await parts());
  // Playlist hiding off: the whole list and its count, whatever the level.
  await evaluate(opt, asYT(`s.leaks.playlists = false`));
  check('playlist page: Playlist hiding off lists every part and shows the count', await waitFor(plp, `[...document.querySelectorAll('yt-lockup-view-model')].filter(r => r.offsetParent).length === 12 && getComputedStyle(document.getElementById('pl-count')).display !== 'none' && !document.querySelector('.obf-later')`), await parts());
  await evaluate(opt, asYT(`s.leaks.playlists = true`));
  await waitFor(plp, `[...document.querySelectorAll('yt-lockup-view-model')].filter(r => r.offsetParent).length === 6`);
  // Hovering a row takes its resume bar away with its badge; where you are must not move
  // (it did, and the list flickered as rows came and went under the pointer).
  // (Two bars go here, parts 2 and 3, so that forgetting them would move where you are back to part 2.)
  await evaluate(plp, `window.__bars = ['#row-2', '#row-3'].map(r => document.querySelector(r + ' yt-thumbnail-bottom-overlay-view-model')); __bars.forEach(b => b.remove())`);
  await new Promise((r) => setTimeout(r, 400));
  check('playlist page: rows whose bars YouTube took away (hover) keep the list as it was', (await parts()) === '1,2,3,4,5,6', await parts());
  await evaluate(plp, `__bars.forEach((b, i) => document.querySelector(['#row-2', '#row-3'][i] + ' yt-thumbnail-view-model').prepend(b))`);
  // YouTube swaps a row's time badge for "Watch later" / "Add to queue" while it's hovered.
  const rowBadge = (n) => evaluate(plp, `(() => { const b = document.querySelector('#row-${n} .obf-badge'); return b && getComputedStyle(b).display !== 'none' ? b.getAttribute('data-label') : null; })()`);
  await waitFor(plp, `!!document.querySelector('#row-2 .obf-badge')`);
  const before = await rowBadge(2);
  await evaluate(plp, `window.__ov = document.querySelector('#row-2 yt-thumbnail-bottom-overlay-view-model'); __ov.remove()`);
  await new Promise((r) => setTimeout(r, 400));
  check('playlist page: a row keeps its badge while YouTube takes its own away (hover)', !!before && (await rowBadge(2)) === before, `${before} → ${await rowBadge(2)}`);
  await evaluate(plp, `document.querySelector('#row-2 yt-thumbnail-view-model').prepend(__ov)`);
  await new Promise((r) => setTimeout(r, 400));
  check('…and after', (await rowBadge(2)) === before, String(await rowBadge(2)));
  await evaluate(plp, `document.querySelector('#row-4 yt-thumbnail-bottom-overlay-view-model').remove(); document.querySelector('#row-4 a').setAttribute('href', '/watch?v=otherxxxxxx')`);
  check('…but not once the card shows another video', await waitFor(plp, `!document.querySelector('#row-4 .obf-badge')`));
  // Hover-to-reveal: ours shows the real length (YouTube's own may be gone on hover).
  await evaluate(opt, asYT(`s.leaks.hoverToReveal = true`));
  await waitFor(plp, `document.documentElement.classList.contains('obf-hover-reveal')`);
  const r1 = await evaluate(plp, `(() => { const r = document.querySelector('#row-1 yt-thumbnail-view-model').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r1.x, y: r1.y }, plp);
  check('hover to reveal: the row\'s badge shows the real length', await waitFor(plp, `getComputedStyle(document.querySelector('#row-1 .obf-badge'), '::before').content === '"20:48"'`),
    await evaluate(plp, `getComputedStyle(document.querySelector('#row-1 .obf-badge'), '::before').content`));
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 }, plp);
  check('…and its stand-in again when the pointer leaves', await waitFor(plp, `getComputedStyle(document.querySelector('#row-1 .obf-badge'), '::before').content !== '"20:48"'`));
  await evaluate(opt, asYT(`s.leaks.hoverToReveal = false`));
  // YouTube's dark theme: the button must stand out (it came out dark on dark).
  await evaluate(plp, `document.documentElement.setAttribute('dark', '')`);
  check('playlist page: "Show the next 3" is light on dark in the dark theme', await evaluate(plp, `(() => { const b = document.querySelector('.obf-later-more'); const cs = getComputedStyle(b); return cs.color === 'rgb(241, 241, 241)' && cs.backgroundColor === 'rgb(39, 39, 39)'; })()`),
    await evaluate(plp, `(() => { const cs = getComputedStyle(document.querySelector('.obf-later-more')); return cs.color + ' on ' + cs.backgroundColor; })()`));
  await evaluate(plp, `document.documentElement.removeAttribute('dark')`);
  // Dark Reader darkens YouTube but not our styles; it marks the page with data-darkreader-scheme.
  await evaluate(plp, `document.documentElement.setAttribute('data-darkreader-scheme', 'dark')`);
  check('…and under Dark Reader\'s dark mode too', await evaluate(plp, `(() => { const cs = getComputedStyle(document.querySelector('.obf-later-more')); return cs.color === 'rgb(241, 241, 241)' && cs.backgroundColor === 'rgb(39, 39, 39)'; })()`));
  await evaluate(plp, `document.documentElement.removeAttribute('data-darkreader-scheme')`);
  check('…and dark on a solid light grey otherwise', await evaluate(plp, `(() => { const cs = getComputedStyle(document.querySelector('.obf-later-more')); return cs.color === 'rgb(15, 15, 15)' && cs.backgroundColor === 'rgb(242, 242, 242)'; })()`));
  // A playlist listed last part first (Part 12, Part 11, …): walked from the bottom, note on top.
  const descUrl = `${ORIGIN}/playlist?list=PLdesc`;
  const desc = await open(descUrl);
  await waitFor(desc, `document.documentElement.classList.contains('obf-on') && !!document.querySelector('.obf-later[data-kind=page]')`);
  const descParts = () => evaluate(desc, `[...document.querySelectorAll('yt-lockup-view-model')].filter(r => r.offsetParent).map(r => r.id.slice(4)).join(',')`);
  check('newest-first playlist: "Next 3" lists parts 6 down to 1 (not 12 down to 7)', await waitFor(desc, `[...document.querySelectorAll('yt-lockup-view-model')].filter(r => r.offsetParent).map(r => r.id.slice(4)).join(',') === '6,5,4,3,2,1'`), await descParts());
  check('newest-first playlist: the note sits above the list', await evaluate(desc, `document.querySelector('#pl-page #contents').previousElementSibling?.classList.contains('obf-later') && !document.querySelector('#pl-page #contents').nextElementSibling?.classList.contains('obf-later')`));
  await evaluate(desc, `document.querySelector('.obf-later[data-kind=page] button').click()`);
  check('newest-first playlist: "Show the next 3" adds parts 7–9 above', await waitFor(desc, `[...document.querySelectorAll('yt-lockup-view-model')].filter(r => r.offsetParent).map(r => r.id.slice(4)).join(',') === '9,8,7,6,5,4,3,2,1'`), await descParts());
  // The popup lists the series' channel; its rule decides the whole page. Back to "None"
  // past where you are, the default.
  await evaluate(opt, asYT(`s.leaks.playlistUpcoming = 0`));
  await popupOn(await tabOf(plUrl));
  check('playlist page: the popup lists its channel', await waitFor(pop, `!document.getElementById('channels-card').hidden && document.getElementById('video-card').hidden`) && (await rows()) === 'Series Channel=rules', await rows());
  await pick(0, 'never');
  check('playlist page: "Never hide" for its channel shows every part and the count', await waitFor(plp, `[...document.querySelectorAll('yt-lockup-view-model')].filter(r => r.offsetParent).length === 12 && getComputedStyle(document.getElementById('pl-count')).display !== 'none'`), await parts());
  await pick(0, 'custom:blackout');
  check('playlist page: "Custom: Blackout" for its channel lists up to part 3', await waitFor(plp, `[...document.querySelectorAll('yt-lockup-view-model')].filter(r => r.offsetParent).length === 3`), await parts());
  await evaluate(pop, `Obf.settings.update('sites.youtube', false)`);
  await evaluate(pop, `render()`);
  check('playlist page, YouTube Off: the popup still lets you set its channel', await evaluate(pop, `document.getElementById('main').classList.contains('off') && getComputedStyle(document.getElementById('channels-card')).pointerEvents !== 'none'`));
  check('playlist page, YouTube Off: "Custom: Blackout" still lists up to part 3 and hides the count', await waitFor(plp, `[...document.querySelectorAll('yt-lockup-view-model')].filter(r => r.offsetParent).length === 3 && getComputedStyle(document.getElementById('pl-count')).display === 'none' && !!document.querySelector('.obf-later[data-kind=page]')`), await parts());
  await pick(0, 'rules');
  check('playlist page, YouTube Off: back to "Site rules" shows every part', await waitFor(plp, `[...document.querySelectorAll('yt-lockup-view-model')].filter(r => r.offsetParent).length === 12 && getComputedStyle(document.getElementById('pl-count')).display !== 'none' && !document.querySelector('.obf-later')`), await parts());
  await evaluate(pop, `Obf.settings.update('sites.youtube', true)`);
  await evaluate(pop, `Obf.settings.updateFor('youtube', 'rules.alwaysChannels', []).then(() => Obf.settings.updateFor('youtube', 'rules.neverChannels', []))`);
  const popupBar = (site) => evaluate(pop, `(() => { const keep = [tabSite, state]; tabSite = '${site}'; state = null; render(); const out = [...document.getElementById('progressBar').options].filter(o => !o.hidden).map(o => o.value).join() + '|' + document.documentElement.dataset.theme; [tabSite, state] = keep; render(); return out; })()`);
  check('popup: on Netflix the bar offers our styles too, in Netflix\'s colours', (await popupBar('netflix')) === 'off,fuzzy,decoy,native|netflix', await popupBar('netflix'));
  check('popup: on Prime Video the bar offers our styles too, in its colours', (await popupBar('prime')) === 'off,fuzzy,decoy,native|prime', await popupBar('prime'));
  // Streaming sites have no channels: one narrow column, "This video" only while one plays.
  const popupLayout = (site, meta) => evaluate(pop, `(() => { const keep = [tabSite, state, askTab]; tabSite = '${site}'; state = { site: '${site}', siteOn: true, revealed: false, meta: ${JSON.stringify(meta)}, decision: { protect: true, reason: '' } }; askTab = async () => state; render();
    const out = { compact: document.body.classList.contains('compact'), w: Math.ceil(document.body.getBoundingClientRect().width), h: Math.ceil(document.body.getBoundingClientRect().height), reveal: document.getElementById('reveal').textContent, typeRow: !!document.getElementById('type-row').getClientRects().length, playlist: document.getElementById('playlist-row').getClientRects().length ? document.getElementById('playlist-name').textContent : null, video: !document.getElementById('video-card').hidden, channels: !document.getElementById('channels-card').hidden,
      order: [...document.querySelectorAll('.level, #video-card, .preview')].filter((e) => e.getClientRects().length).sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map((e) => e.id || e.className.split(' ')[0]).join() };
    [tabSite, state, askTab] = keep; render(); return out; })()`);
  let lay = await popupLayout('prime', null);
  check('popup on a Prime title page: one narrow column, no empty "This video" card', lay.compact && lay.w <= 330 && !lay.video && !lay.channels, JSON.stringify(lay));
  lay = await popupLayout('netflix', { site: 'netflix', videoId: '1', title: 'Stranger Things · E3' });
  check('popup in the Netflix player: "This video" comes last, under the example; no video type switch (no right column)', lay.compact && lay.video && !lay.typeRow && lay.order === 'level,preview,video-card', JSON.stringify(lay));
  check('popup in the Netflix player: "Series length hiding" last on the left', lay.playlist === 'Series length hiding', JSON.stringify(lay));
  check('popup in the Netflix player: no scrolling (under 600px tall), a short reveal button beside the title', lay.h <= 600 && lay.reveal === 'Show length', JSON.stringify(lay));
  // Worst case: a two-line title and the "Custom" note on top of Series length hiding.
  await evaluate(pop, `Obf.settings.updateFor('netflix', 'preset', 'vague').then(() => Obf.settings.updateFor('netflix', 'display.timeLeft', 'acts'))`);
  await new Promise((r) => setTimeout(r, 300));
  lay = await popupLayout('netflix', { site: 'netflix', videoId: '1', title: 'Stranger Things · E3 · Chapter Three: Holly, Jolly and a title that keeps going' });
  check('popup in the Netflix player: still no scrolling with the Custom note', lay.h <= 600, JSON.stringify(lay));
  await evaluate(pop, `Obf.settings.updateFor('netflix', 'display.timeLeft', 'vague')`);
  lay = await popupLayout('youtube', { videoId: 'x', title: 'A video', channel: 'C', channelId: 'UCx' });
  check('popup on YouTube keeps its two columns, with "Playlist hiding"', !lay.compact && lay.w > 600 && lay.typeRow && lay.playlist === 'Playlist hiding', JSON.stringify(lay));

  check('no uncaught errors', errors.length === 0, errors.map((e) => e.text).join(' | '));

  // --- Auto-reload (dev/reloader.js): bump the stamp → extension reloads, open tabs refresh ---
  const edited = JSON.parse(readFileSync(join(extDir, 'manifest.json'), 'utf8'));
  edited.version = '9.9.9';
  writeFileSync(join(extDir, 'manifest.json'), JSON.stringify(edited, null, 2));
  await evaluate(s, `window.__beforeReload = true`);
  writeFileSync(join(extDir, 'dev/reload-stamp.txt'), `smoke-${Date.now()}\n`);
  let version = null;
  for (let i = 0; i < 20 && version !== '9.9.9'; i++) {
    await new Promise((r) => setTimeout(r, 500));
    try {
      // Extension pages close when it reloads, so look from a fresh one each time.
      const page = await open(`chrome-extension://${extId}/src/ui/options.html`);
      version = await evaluate(page, `chrome.runtime.getManifest().version`);
    } catch (_) {}
  }
  check('auto-reload: bumping the stamp reloads the extension', version === '9.9.9', `manifest version seen: ${version}`);
  check('auto-reload: open video tab is refreshed with the new scripts', await waitFor(s, `window.__beforeReload === undefined && document.documentElement.classList.contains('obf-on')`, 10000));
  // A refreshed video page would start playing by itself, out loud: muted, held paused, then unmuted.
  const ext = await open(`chrome-extension://${extId}/src/ui/options.html`);
  const watchUrl = await evaluate(s, 'location.href');
  const muted = () => evaluate(ext, `chrome.tabs.query({}).then(ts => ts.find(t => t.url === ${JSON.stringify(watchUrl)})?.mutedInfo.muted ?? null)`);
  await evaluate(s, `document.querySelector('video').play().catch(() => {})`);
  await new Promise((r) => setTimeout(r, 400));
  check('auto-reload: the refreshed tab is muted and its video kept paused', (await muted()) === true && (await evaluate(s, `document.querySelector('video').paused`)) === true,
    `muted=${await muted()} paused=${await evaluate(s, `document.querySelector('video').paused`)}`);
  check('…then unmuted after a few seconds', await waitFor(ext, `chrome.tabs.query({}).then(ts => ts.find(t => t.url === ${JSON.stringify(watchUrl)})?.mutedInfo.muted === false)`, 9000), `muted=${await muted()}`);
  exitCode = results.every((r) => r.ok) ? 0 : 1;
} catch (e) {
  check('harness', false, e.stack || String(e));
  if (errors.length) console.log('Page errors:\n' + errors.map((x) => `  ${x.text} ${x.url || ''}`).join('\n'));
} finally {
  for (const r of results) console.log(`${r.ok ? '✓' : '✗'} ${r.name}${r.detail ? `  (${r.detail})` : ''}`);
  if (exitCode && browser.stderr().trim()) console.log('\nChrome stderr (tail):\n' + browser.stderr().trim().split('\n').slice(-8).join('\n'));
  browser.close();
  server.close();
  setTimeout(() => {
    rmSync(work, { recursive: true, force: true });
    process.exit(exitCode);
  }, 400);
}
