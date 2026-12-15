/*
 * Live check against real twitch.tv (needs network). Twitch's markup changes without
 * notice, so this is the test that tells you a selector went stale. Loads the extension
 * unmodified and uses Games Done Quick's VODs, which stay up for years.
 *
 *   npm run smoke:twitch
 *   SHOTS=/tmp/shots npm run smoke:twitch     # also saves screenshots
 *   TWITCH_VOD=2959886629 npm run smoke:twitch
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './cdp.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CHANNEL = 'gamesdonequick';
const LIST = `https://www.twitch.tv/${CHANNEL}/videos?filter=archives&sort=time`;
const GAME = 'https://www.twitch.tv/directory/category/super-mario-64/videos?sort=time';
const SEARCH = 'https://www.twitch.tv/search?term=speedrun&type=videos';

const browser = await launch();
const { open, evaluate, waitFor } = browser;
const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: !!ok, detail });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (s, name, opts) => process.env.SHOTS && writeFileSync(join(process.env.SHOTS, name), await browser.screenshot(s, opts));
let exitCode = 1;

// What a card's length badge looks like right now: Twitch's own clock hidden, and ours (if
// any) showing a label that isn't a clock.
const BADGES = `(() => {
  const shown = (el) => { for (; el; el = el.parentElement) { const cs = getComputedStyle(el); if (cs.opacity === '0' || cs.visibility === 'hidden' || cs.display === 'none') return false; } return true; };
  const clock = /^\\d{1,2}(:\\d{2}){1,2}$/;
  const stats = [...document.querySelectorAll('.tw-media-card-stat')].filter(e => !e.closest('.obf-tw-badge'));
  const lengths = stats.filter(e => clock.test(e.textContent.trim()));
  const ours = [...document.querySelectorAll('.obf-tw-badge')];
  return {
    lengths: lengths.length, shown: lengths.filter(shown).length, visible: lengths.filter(shown).map(e => e.textContent.trim()).slice(0, 5),
    others: stats.length - lengths.length, othersShown: stats.filter(e => !clock.test(e.textContent.trim()) && shown(e)).length,
    ours: ours.length, oursShown: ours.filter(shown).length,
    labels: [...new Set(ours.map(b => (b.querySelector('[data-label]') || b).getAttribute('data-label')))].slice(0, 6),
    items: document.querySelectorAll('[data-obf-item]').length,
    keys: [...document.querySelectorAll('[data-obf-key]')].map(e => e.dataset.obfKey).slice(0, 4),
    // Cards whose length shows when it shouldn't, or is hidden when it should show.
    wrong: [...document.querySelectorAll('[data-obf-item]')].filter(item => {
      const len = [...item.querySelectorAll('.tw-media-card-stat')].find(e => !e.closest('.obf-tw-badge') && clock.test(e.textContent.trim()));
      return len && shown(len) !== (item.dataset.obfItem === 'reveal');
    }).length,
    reveal: document.querySelectorAll('[data-obf-item="reveal"]').length,
    wholeThumb: [...document.querySelectorAll('[data-obf-dur]')].some(e => e.querySelector('img, video')),
  };
})()`;

try {
  const extId = await browser.loadExtension(ROOT);
  const opt = await open(`chrome-extension://${extId}/src/ui/options.html`);
  await waitFor(opt, `!!(window.Obf && Obf.settings)`);
  // Twitch's settings: a level, plus anything else, written the way the settings page does.
  const setTwitch = (level, extra = {}) => evaluate(opt, `Obf.settings.load().then(raw => {
    let s = Obf.settings.forSite(raw, 'twitch');
    ${level ? `s = Obf.presets.apply(s, '${level}');` : ''}
    for (const [k, v] of Object.entries(${JSON.stringify(extra)})) s = Obf.settings.setPath(s, k, v);
    return Obf.settings.save(Obf.settings.commitSite(raw, 'twitch', s));
  })`);

  // ---------- A VOD ----------
  // The channel's newest past broadcast (a fixed id would expire: Twitch keeps them 60 days).
  const l = await open(LIST);
  await waitFor(l, `!!document.querySelector('article a[href^="/videos/"]')`, 25000);
  const vodId = process.env.TWITCH_VOD ||
    (await evaluate(l, `(/\\/videos\\/(\\d+)/.exec(document.querySelector('article a[href^="/videos/"]')?.getAttribute('href') || '') || [])[1]`));
  check('found a VOD to test', !!vodId, String(vodId));
  const v = await open(`https://www.twitch.tv/videos/${vodId}`);
  check('VOD page protected', await waitFor(v, `document.documentElement.classList.contains('obf-protect')`, 25000));
  check('VOD details read (not pending)', await waitFor(v, `!!document.querySelector('.vod-seekbar-time-labels') && document.documentElement.classList.contains('obf-protect')`, 20000));
  await sleep(1500);
  const player = await evaluate(v, `(() => {
    const disp = (sel) => { const e = document.querySelector(sel); return e ? getComputedStyle(e).display : 'missing'; };
    const left = document.querySelector('.player-controls__left-control-group');
    const chapters = left && [...left.children].find(c => c.querySelector('.chapter-select-button__chapters'));
    return {
      duration: disp('[data-a-target="player-seekbar-duration"]'),
      current: disp('[data-a-target="player-seekbar-current-time"]'),
      skips: document.querySelectorAll('.player-controls__left-control-group .obf-skip').length,
      toggle: !!document.querySelector('.player-controls__left-control-group .obf-bar-toggle'),
      chapters: chapters ? getComputedStyle(chapters).display : 'none on this VOD',
      seekbar: (() => { const b = document.querySelector('[data-a-target="player-seekbar"] .seekbar-bar'); return b ? getComputedStyle(b).visibility : 'missing'; })(),
    };
  })()`);
  check('player: total hidden, elapsed shown', player.duration === 'none' && player.current !== 'none', JSON.stringify(player));
  check('player: skip buttons + bar toggle mounted', player.skips >= 2 && player.toggle, JSON.stringify(player));
  check('player: chapter button and list hidden', player.chapters === 'none' || player.chapters === 'none on this VOD', player.chapters);
  check('player: native seek bar hidden (bar off by default)', player.seekbar === 'hidden', player.seekbar);

  // Skip buttons move Twitch's player, and Twitch's own clock follows.
  const seek = await evaluate(v, `(async () => {
    const video = document.querySelector('[data-a-target="video-player"] video');
    if (!video) return null;
    video.muted = true;
    await video.play().catch(() => {});
    for (let i = 0; i < 50 && !(video.readyState >= 2); i++) await new Promise(r => setTimeout(r, 100));
    const before = video.currentTime;
    const fwd = [...document.querySelectorAll('.obf-skip')].find(b => /^Forward/.test(b.getAttribute('aria-label') || b.title || ''));
    if (!fwd) return { before, error: 'no forward button' };
    fwd.click();
    const after = video.currentTime;
    // Twitch rebuffers after a seek; its clock catches up once playback resumes.
    const secs = () => document.querySelector('[data-a-target="player-seekbar-current-time"]').textContent.split(':').reduce((a, b) => a * 60 + Number(b), 0);
    for (let i = 0; i < 100 && Math.abs(secs() - video.currentTime) > 3; i++) await new Promise(r => setTimeout(r, 100));
    return { before, after, now: video.currentTime, label: document.querySelector('[data-a-target="player-seekbar-current-time"]').textContent, step: fwd.getAttribute('aria-label') || fwd.title };
  })()`);
  check('player: forward skip moves the video', seek && seek.after - seek.before >= 5, JSON.stringify(seek));
  const labelSecs = seek && seek.label ? seek.label.split(':').reduce((a, b) => a * 60 + Number(b), 0) : -1;
  check("player: Twitch's own clock follows a skip", seek && Math.abs(labelSecs - seek.now) <= 3, JSON.stringify(seek));

  // Vague: our clock shows words next to the (hidden) total; the bar can be switched on.
  await setTwitch('vague');
  check('clock: words in the player (Vague)', await waitFor(v, `(() => { const c = document.querySelector('.vod-seekbar-time-labels .obf-time-info'); return c && !c.hidden && /[a-z]/i.test(c.textContent) && !/\\d:\\d/.test(c.textContent); })()`, 8000),
    await evaluate(v, `document.querySelector('.vod-seekbar-time-labels')?.innerText`));
  // Rounding: a rounded total from the VOD's real length. (Twitch's player sometimes gives the
  // <video> 2^30 seconds; twitch.js reads the length from Twitch's own label instead.)
  await setTwitch('peek');
  await waitFor(v, `/~\\d/.test(document.querySelector('.vod-seekbar-time-labels .obf-time-info')?.textContent || '')`, 8000);
  const peekClock = await evaluate(v, `({ text: document.querySelector('.vod-seekbar-time-labels .obf-time-info')?.textContent, real: +[...document.querySelectorAll('[data-a-target="player-seekbar-duration"]')].map(e => e.getAttribute('data-a-value')).find(Boolean), video: document.querySelector('[data-a-target="video-player"] video').duration })`);
  const hrs = Number((/~(\d+)\s*hr/.exec(peekClock.text || '') || [])[1]);
  check('clock: rounded total from the real length (Rounding)', hrs > 0 && Math.abs(hrs - peekClock.real / 3600) < 2, JSON.stringify(peekClock));
  await setTwitch('vague');
  await evaluate(v, `document.querySelector('.obf-bar-toggle').click()`);
  check('bar: toggle mounts the padded track in the seek bar', await waitFor(v, `!!document.querySelector('[data-a-target="player-seekbar"] > .obf-track')`, 6000));
  // As if an hour had been watched, then click a quarter of the way along the watched part.
  await evaluate(v, `document.querySelector('[data-a-target="video-player"] video').currentTime = 3600`);
  await waitFor(v, `parseFloat(document.querySelector('.obf-track-fill').style.width) > 1`, 15000);
  const box = await evaluate(v, `(() => {
    const track = document.querySelector('[data-a-target="player-seekbar"] > .obf-track');
    const r = track.getBoundingClientRect();
    const fill = track.querySelector('.obf-track-fill').getBoundingClientRect().width;
    return { x: r.left + fill * 0.25, y: r.top + r.height / 2, width: r.width, fill };
  })()`);
  // Twitch only shows its controls while the pointer moves over the player.
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
    await browser.send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 }, v);
  }
  await sleep(1200);
  const trackSeek = { ...box, after: await evaluate(v, `document.querySelector('[data-a-target="video-player"] video').currentTime`) };
  check('bar: clicking the padded track seeks', trackSeek.width > 100 && trackSeek.fill > 8 && trackSeek.after > 300 && trackSeek.after < 2000, JSON.stringify(trackSeek));
  // Twitch's hover preview (a frame and the time there) never shows over the padded bar, not
  // even when Twitch's own bar is sent the pointer events directly. (Ours, in .obf-track, may.)
  await evaluate(v, `(() => {
    const sb = [...document.querySelectorAll('[data-a-target="player-seekbar"]')].find(e => e.getClientRects().length);
    const r = sb.getBoundingClientRect();
    for (const t of ['pointerover', 'pointerenter', 'pointermove', 'mouseover', 'mouseenter', 'mousemove'])
      sb.dispatchEvent(new (t.startsWith('pointer') ? PointerEvent : MouseEvent)(t, { bubbles: true, clientX: r.left + r.width * 0.4, clientY: r.top + 2 }));
  })()`);
  await sleep(1500);
  const tips = await evaluate(v, `(() => {
    const shown = (el) => { for (; el; el = el.parentElement) { const cs = getComputedStyle(el); if (cs.opacity === '0' || cs.visibility === 'hidden' || cs.display === 'none') return false; } return true; };
    const out = [];
    for (const ctl of document.querySelectorAll('[data-a-target="player-controls"]')) {
      const w = document.createTreeWalker(ctl, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        const e = n.parentElement;
        if (/\\d+:\\d{2}/.test(n.nodeValue) && !e.closest('[data-a-target="player-seekbar-current-time"], .obf-time-info, .obf-track') && shown(e)) out.push(n.nodeValue.trim());
      }
    }
    return out;
  })()`);
  check("bar: Twitch's hover time stays hidden", tips.length === 0, JSON.stringify(tips));
  await shot(v, 'tw-vod.png');
  await evaluate(v, `document.querySelector('.obf-bar-toggle').click()`);

  // The popup on the VOD: its details, the streamer's picture, Twitch's colours.
  const pop = await open(`chrome-extension://${extId}/src/ui/popup.html`);
  await waitFor(pop, `!!document.querySelector('#levels input:checked')`);
  const popVod = await evaluate(pop, `chrome.tabs.query({ url: '*://www.twitch.tv/videos/*' }).then(async ([t]) => {
    if (!t) return null;
    tabId = t.id; tabSite = 'twitch';
    await refreshState();
    settle();
    for (let i = 0; i < 40 && document.getElementById('channel-avatar').hidden; i++) await new Promise((r) => setTimeout(r, 100));
    const state = await chrome.tabs.sendMessage(t.id, { type: 'obf:state' });
    return { meta: state.meta, decision: state.decision && state.decision.rule, channel: document.getElementById('channel-name').textContent,
      avatar: !document.getElementById('channel-avatar').hidden, theme: document.documentElement.dataset.theme };
  })`);
  check('popup: VOD title, channel and game read', popVod && popVod.meta && popVod.meta.title && popVod.meta.channel && popVod.meta.channelHandle === CHANNEL && popVod.meta.category,
    JSON.stringify(popVod && popVod.meta));
  check('popup: streamer named, with picture', popVod && popVod.channel.trim() && popVod.avatar, JSON.stringify(popVod && { channel: popVod.channel, avatar: popVod.avatar }));
  check('popup: Twitch colours', popVod && popVod.theme === 'twitch', popVod && popVod.theme);
  await shot(pop, 'tw-popup.png', { width: 400, height: 640 });

  // ---------- A channel's VODs ----------
  await setTwitch('blackout');
  await evaluate(l, 'location.reload()');
  await sleep(500);
  await waitFor(l, `document.querySelectorAll('article [data-obf-dur]').length > 2`, 25000);
  await sleep(1000);
  let b = await evaluate(l, BADGES);
  check('channel page: VOD lengths hidden (Blackout)', b.lengths > 2 && b.visible.length === 0, JSON.stringify(b));
  check('channel page: views and dates still show', b.others > 0 && b.othersShown === b.others, JSON.stringify(b));
  check('channel page: cards credited to the channel', b.items > 2 && b.keys.every((k) => k.toLowerCase().endsWith('|' + CHANNEL) || /\|[^|]+$/.test(k)), JSON.stringify(b.keys));
  check('no whole thumbnail tagged as a length', !b.wholeThumb);
  const balloons = await evaluate(l, `[...document.querySelectorAll('article .preview-card-game-balloon')].map(e => getComputedStyle(e).display)`);
  check('channel page: cards\' chapter buttons hidden', balloons.every((d) => d === 'none'), `${balloons.length} cards with chapters`);
  await setTwitch('vague');
  await waitFor(l, `[...document.querySelectorAll('.obf-tw-badge')].length > 2`, 6000);
  await sleep(500);
  b = await evaluate(l, BADGES);
  check('channel page: words in place of lengths (Vague)', b.oursShown > 2 && b.visible.length === 0 && b.labels.every((x) => x && !/\d:\d/.test(x)), JSON.stringify(b));
  await setTwitch('peek');
  await waitFor(l, `[...document.querySelectorAll('.obf-tw-badge [data-label]')].some(e => /~|h|min/.test(e.getAttribute('data-label')))`, 6000);
  b = await evaluate(l, BADGES);
  check('channel page: rounded lengths (Rounding)', b.oursShown > 2 && b.visible.length === 0 && b.labels.some((x) => /~/.test(x)), JSON.stringify(b.labels));
  await shot(l, 'tw-channel.png');
  // Hover to reveal: the real length while the pointer is over a thumbnail.
  await setTwitch(null, { 'leaks.hoverToReveal': true });
  await waitFor(l, `document.documentElement.classList.contains('obf-hover-reveal')`, 5000);
  const card = await evaluate(l, `(() => { const a = document.querySelector('article [data-a-target="preview-card-image-link"]'); a.scrollIntoView({ block: 'center' }); const r = a.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: card.x, y: card.y }, l);
  await sleep(400);
  const peek = await evaluate(l, `(() => {
    const a = document.querySelector('article [data-a-target="preview-card-image-link"]');
    const real = a.querySelector('[data-obf-dur]'), ours = a.querySelector('.obf-tw-badge');
    return { real: real && getComputedStyle(real).opacity, ours: ours && getComputedStyle(ours).visibility, text: real && real.textContent };
  })()`);
  check('hover to reveal: the real length under the pointer', peek.real === '1' && peek.ours !== 'visible', JSON.stringify(peek));
  await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 }, l);
  await setTwitch(null, { 'leaks.hoverToReveal': false });

  // Channels on screen, from the popup.
  const listed = (url) => evaluate(pop, `chrome.tabs.query({ url: '${url}' }).then(async ([t]) => {
    if (!t) return null;
    tabId = t.id; tabSite = 'twitch';
    await refreshState();
    connectChannels();
    for (let i = 0; i < 40 && !document.querySelector('#channel-list .ch-row'); i++) await new Promise((r) => setTimeout(r, 100));
    await new Promise((r) => setTimeout(r, 300));
    return { card: !document.getElementById('channels-card').hidden, video: !document.getElementById('video-card').hidden,
      rows: [...document.querySelectorAll('#channel-list .ch-row')].map(li => ({ name: li.querySelector('.ch-name').textContent, pic: !li.querySelector('img').hidden })) };
  })`);
  const own = await listed(`*://www.twitch.tv/${CHANNEL}/videos*`);
  check('channels on screen: a channel page lists that channel', own && own.card && own.rows.length >= 1 && own.rows[0].name.toLowerCase() === CHANNEL, JSON.stringify(own));

  // ---------- A game's VODs ----------
  const g = await open(GAME);
  await waitFor(g, `document.querySelectorAll('article[data-obf-item]').length > 2`, 25000);
  await sleep(1500);
  b = await evaluate(g, BADGES);
  check('game page: lengths replaced', b.lengths > 2 && b.visible.length === 0 && b.oursShown > 2, JSON.stringify(b));
  check('game page: cards read with channel and game', b.keys.length > 0 && b.keys.every((k) => /\|Super Mario 64\|.+\|[^|]+$/.test(k)), JSON.stringify(b.keys));
  const many = await listed('*://www.twitch.tv/directory/category/*');
  check('channels on screen: a game page lists its streamers, with pictures', many && many.card && many.rows.length >= 2 && many.rows.filter((r) => r.pic).length >= many.rows.length / 2, JSON.stringify(many && many.rows.slice(0, 5)));

  // Auto mode: a game on the Off list shows its lengths; another game's stay hidden.
  await setTwitch(null, { 'rules.mode': 'auto', 'rules.ignoreCategories': ['Super Mario 64'] });
  // The category comes before the title's Blackout words ("race", "tournament"), so cards that
  // name the game show; cards without one go by their title.
  await waitFor(g, `document.querySelectorAll('article[data-obf-item="reveal"]').length > 10`, 6000);
  await sleep(500);
  b = await evaluate(g, BADGES);
  check('auto rules: a game on the show list shows real lengths', b.reveal > b.items / 2 && b.wrong === 0, JSON.stringify({ ...b, keys: undefined }));
  await setTwitch(null, { 'rules.mode': 'always', 'rules.ignoreCategories': [] });
  await waitFor(g, `[...document.querySelectorAll('article[data-obf-item]')].every(a => a.dataset.obfItem === 'protect')`, 6000);

  // Site off, but this channel has its own rule: only its VODs stay hidden.
  await evaluate(opt, `Obf.settings.load().then(raw => { raw.sites.twitch = false; const s = Obf.settings.forSite(raw, 'twitch'); s.rules.alwaysChannels = [{ name: 'GamesDoneQuick', handle: '${CHANNEL}', level: 'vague' }]; return Obf.settings.save(Obf.settings.commitSite(raw, 'twitch', s)); })`);
  await waitFor(l, `document.documentElement.classList.contains('obf-own')`, 6000);
  await sleep(800);
  b = await evaluate(l, BADGES);
  check('site off + channel rule: that channel stays hidden, in its level', b.visible.length === 0 && b.oursShown > 2, JSON.stringify(b));
  await sleep(300);
  b = await evaluate(g, BADGES);
  check('site off: other channels show real lengths', b.lengths > 2 && b.shown === b.lengths && b.oursShown === 0, JSON.stringify(b));
  await evaluate(opt, `Obf.settings.load().then(raw => { raw.sites.twitch = true; const s = Obf.settings.forSite(raw, 'twitch'); s.rules.alwaysChannels = []; return Obf.settings.save(Obf.settings.commitSite(raw, 'twitch', s)); })`);

  // ---------- Clips: capped at a minute, so their lengths are left alone ----------
  const clips = await open(`https://www.twitch.tv/${CHANNEL}/clips?filter=clips&range=all`);
  await waitFor(clips, `[...document.querySelectorAll('article .tw-media-card-stat')].some(e => /^\\d{1,2}:\\d{2}$/.test(e.textContent.trim()))`, 25000);
  await sleep(1500);
  b = await evaluate(clips, BADGES);
  check('clips: lengths left alone (not VODs)', b.lengths > 2 && b.shown === b.lengths && b.items === 0 && b.ours === 0, JSON.stringify({ ...b, keys: undefined }));

  // ---------- Moving between VODs inside Twitch ----------
  // From a never-hide channel's VOD to another channel's: the new VOD must never show
  // unprotected while Twitch still has the old VOD's details up.
  const other = await evaluate(g, `(() => { const a = document.querySelector('article [data-a-target="preview-card-image-link"][href^="/videos/"]'); const ch = a.closest('article').querySelector('[data-a-target="preview-card-channel-link"]'); return { id: a.getAttribute('href').split('/')[2], login: ch && ch.getAttribute('href').slice(1).toLowerCase() }; })()`);
  await evaluate(opt, `Obf.settings.load().then(raw => { const s = Obf.settings.forSite(raw, 'twitch'); s.rules.neverChannels = [{ name: '${other.login}', handle: '${other.login}' }]; return Obf.settings.save(Obf.settings.commitSite(raw, 'twitch', s)); })`);
  const nav = await open(`https://www.twitch.tv/videos/${other.id}`);
  const shownFirst = await waitFor(nav, `!!document.querySelector('.vod-seekbar-time-labels') && !document.documentElement.classList.contains('obf-protect') && !document.documentElement.classList.contains('obf-pending')`, 25000);
  await sleep(1500);
  // A leak is the new VOD's own length (a different duration than the old one) on screen.
  const watch = await evaluate(nav, `(async () => {
    const durEl = () => [...document.querySelectorAll('[data-a-target="player-controls"]')].find(c => c.getClientRects().length)?.querySelector('[data-a-target="player-seekbar-duration"]');
    const old = durEl()?.getAttribute('data-a-value');
    history.pushState({}, '', '/videos/${vodId}');
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
    const leaks = [];
    let settled = false;
    for (let i = 0; i < 500; i++) {
      const d = durEl();
      const v = d && d.getAttribute('data-a-value');
      if (d && v && v !== old && getComputedStyle(d).display !== 'none') leaks.push(d.textContent);
      if (document.documentElement.classList.contains('obf-protect') && v && v !== old && /${CHANNEL}/i.test(document.querySelector('.metadata-layout__support h1')?.textContent || '')) { settled = true; break; }
      await new Promise(r => setTimeout(r, 50));
    }
    return { old, now: durEl()?.getAttribute('data-a-value'), protect: document.documentElement.classList.contains('obf-protect'), leaks: leaks.slice(0, 3), settled, channel: document.querySelector('.metadata-layout__support h1')?.textContent, url: location.pathname };
  })()`);
  check('navigating VOD to VOD: never-hide channel shown first', shownFirst, other.login);
  check("navigating VOD to VOD: the next VOD's length never shows", watch.settled && watch.leaks.length === 0, JSON.stringify(watch));
  await evaluate(opt, `Obf.settings.load().then(raw => { const s = Obf.settings.forSite(raw, 'twitch'); s.rules.neverChannels = []; return Obf.settings.save(Obf.settings.commitSite(raw, 'twitch', s)); })`);

  // ---------- Search ----------
  const q = await open(SEARCH);
  await waitFor(q, `document.querySelectorAll('[data-a-target="search-result-video"][data-obf-item]').length > 1`, 25000);
  await sleep(1500);
  b = await evaluate(q, BADGES);
  check('search: lengths replaced', b.lengths > 1 && b.visible.length === 0 && b.oursShown > 1, JSON.stringify(b));
  check('search: cards read with channel', b.keys.length > 0 && b.keys.every((k) => /\|[^|]+$/.test(k)), JSON.stringify(b.keys));
  await shot(q, 'tw-search.png');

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
