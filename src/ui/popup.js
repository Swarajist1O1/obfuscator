const S = Obf.settings;
const R = Obf.rules;
const P = Obf.presets;
const $ = (id) => document.getElementById(id);

// What the channel choice means, under the buttons.
const CHANNEL_HELP = {
  rules: 'This channel uses website rules',
  // The site is Off: everything shows except channels with custom rules.
  rulesOff: 'Shown while this site is Off. Custom rules hide it anyway',
  custom: (level) => (level ? `Every video hidden, at ${level.name}` : "Every video hidden, at the site's level"),
  never: "This channel's lengths are always shown",
};

// Human names for the preset fields, for the "Custom" summary.
const FIELD_NAMES = {
  'display.thumbnails': 'thumbnail lengths',
  'display.playerTotal': 'player length',
  'display.timeLeft': 'time left',
  'player.showElapsed': 'elapsed time',
};
const fieldName = (path) => FIELD_NAMES[path] || 'hidden extras';

// What each switch does, shown in the tooltip of its "i" (no hint text in the rows).
const TIPS = {
  'timeleft-row': ['Time left', 'Shows how much of the video is left next to the player clock ("Some time left", "~10 min left").'],
  'color-row': ['Colour coding', 'Tints every length shown by how long it is.'],
  'decoy-row': ['Subversion', 'Every length shown is believable but wrong, sometimes shorter and sometimes longer.'],
  'type-row': ['Video type hiding', 'Hides lengths only where they could spoil something, going by the video\'s category and title.'],
  'playlist-row': ['Playlist hiding', 'Hides how long a playlist is: "3 / ?" instead of "3 / 86". The playlist only shows a few videos from your current position in the playlist (adjustable in settings).'],
  'series-row': ['Series length hiding', 'Hides how many seasons a series has: "? Seasons" instead of "5 Seasons". The episode list only shows a few episodes from your current position in the series (adjustable in settings).'],
  'bar-row': ['Progress bar', 'The same at every level.', [
    ['Off', 'no bar, just the skip buttons, and a button in the player for a padded bar when you want one.'],
    ['Padded', 'drawn against a longer, made-up length, so its end gives nothing away.'],
    ['Subversion', 'drawn against a wrong length, so it can fill up early or end half-way.'],
    ['Normal', "the site's own bar."],
  ]],
};
// Why a row is greyed out, added to its tooltip: 'na' = nothing for it at this level,
// 'disabled' = Obfuscator is off here.
const TIP_STATE = {
  na: 'Nothing to do at this level: it shows no lengths.',
  disabled: 'Obfuscator is off here. Pick a level to use it.',
};
const TIMELEFT_NA = 'Nothing to do at this level: it shows no time left.';

let raw; // settings as stored, with every site's own copy
let settings; // as the current site sees them (S.forSite); what the popup shows and edits
let tabId = null;
let tabSite = null; // site from the tab's address, in case the content script isn't there yet
let state = null; // response from the content script, or null on unsupported pages
let preview = null;

/** Which site the level and switches apply to: the current tab's, or null (nothing to set). */
function scope() {
  return (state && state.site) || tabSite || null;
}

function siteFromUrl(url) {
  try {
    const { hostname, pathname } = new URL(url);
    if (/(^|\.)youtube(-nocookie)?\.com$/.test(hostname)) return 'youtube';
    if (/(^|\.)twitch\.tv$/.test(hostname)) return 'twitch';
    if (/(^|\.)netflix\.com$/.test(hostname)) return 'netflix';
    if (/(^|\.)primevideo\.com$/.test(hostname) || (/^www\.amazon\./.test(hostname) && pathname.startsWith('/gp/video'))) return 'prime';
    if (/(^|\.)hotstar\.com$/.test(hostname)) return 'hotstar';
  } catch (_) {}
  return null;
}

/** Saves a changed view: level and switches go to this site, the rest is shared. */
async function persist(next) {
  raw = await S.save(S.commitSite(raw, scope(), next));
  settings = S.forSite(raw, scope());
}

const setting = (path, value) => persist(S.setPath(settings, path, value));

/** The level last picked (what "Custom" is based on). */
function baseLevel() {
  return P.byId(settings.preset) || P.byId('blackout');
}

async function askTab(type) {
  if (tabId == null) return null;
  try {
    return await chrome.tabs.sendMessage(tabId, { type }, { frameId: 0 });
  } catch (_) {
    return null; // no content script here
  }
}

function entryFor(meta) {
  return { id: meta.channelId || undefined, name: meta.channel || meta.channelHandle, handle: meta.channelHandle || undefined };
}

function inList(list, meta) {
  return list.some((e) => R.channelMatches(e, meta));
}

/** The current channel's entry with custom rules (its own level), or undefined. */
function customEntry(meta) {
  return settings.rules ? settings.rules.alwaysChannels.find((e) => R.channelMatches(e, meta)) : undefined;
}

/** On the never-hide list of this site? */
const isNever = (meta) => !!settings.rules && inList(settings.rules.neverChannels, meta);

/**
 * 'rules' | 'custom' | 'never' for a channel (a channel is on one list at most): the current
 * video's, or `meta` for one in the list of channels on screen.
 * Custom rules (stored in alwaysChannels): always hidden, at `level` (default: the site's level).
 */
async function setChannelRule(rule, level, meta = state.meta) {
  if (!settings.rules) return;
  const rules = structuredClone(settings.rules);
  for (const list of ['alwaysChannels', 'neverChannels']) rules[list] = rules[list].filter((e) => !R.channelMatches(e, meta));
  if (rule === 'custom') {
    const site = P.current(settings, scope());
    rules.alwaysChannels.push({ ...entryFor(meta), level: level || (R.CHANNEL_LEVELS.includes(site) ? site : 'blackout') });
  }
  if (rule === 'never') rules.neverChannels.push(entryFor(meta));
  await persist({ ...settings, rules });
  await refreshState();
}

function buildLevels() {
  const box = $('levels');
  for (const p of P.LEVELS) {
    const label = document.createElement('label');
    label.className = 'level-stop';
    // The explanation lives in the tooltip; the example below shows the effect.
    label.title = `${p.name} · ${p.tagline}\n${p.description}`;
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'level';
    input.value = p.id;
    input.setAttribute('aria-label', `${p.name}, level ${p.level} of ${P.PRESETS.length}: ${p.tagline}. ${p.description}`);
    input.addEventListener('change', async () => {
      await persist(P.choose(settings, p.id, scope()));
      await refreshState();
    });
    const face = document.createElement('span');
    face.className = 'level-face';
    const name = document.createElement('span');
    name.className = 'level-name';
    name.textContent = p.name;
    const pips = document.createElement('span');
    pips.className = 'pips';
    for (let i = 1; i <= P.PRESETS.length; i++) {
      const pip = document.createElement('i');
      if (i <= p.level) pip.className = 'on';
      pips.appendChild(pip);
    }
    face.append(ObfPreview.icon(p.id), name, pips);
    label.append(input, face);
    box.appendChild(label);
  }
  setupTips();
  $('timeleft-icon').appendChild(ObfPreview.icon('timeleft'));
  $('color-icon').appendChild(ObfPreview.icon('color'));
  $('decoy-icon').appendChild(ObfPreview.icon('decoy'));
  $('bar-icon').appendChild(ObfPreview.icon('bar'));
  $('type-icon').appendChild(ObfPreview.icon('type'));
  $('type-settings').appendChild(ObfPreview.icon('settings'));
  $('playlist-settings').appendChild(ObfPreview.icon('settings'));
  $('playlist-icon').appendChild(ObfPreview.icon('playlist'));
  $('open-options').appendChild(ObfPreview.icon('settings'));
  // Custom rules for a channel: Rounding / Vague / Blackout.
  for (const id of R.CHANNEL_LEVELS) {
    const p = P.byId(id);
    const label = document.createElement('label');
    label.title = `${p.name} · ${p.tagline}`;
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'channel-level';
    input.value = id;
    input.addEventListener('change', () => setChannelRule('custom', id));
    const face = document.createElement('span');
    face.append(ObfPreview.icon(id), p.name);
    label.append(input, face);
    $('channel-levels').appendChild(label);
  }
}

/** A switch that sits on top of a level; greyed out when there is nothing for it to act on. */
function renderExtra(row, input, value, applies) {
  const state = !P.isOn(settings, scope()) ? 'disabled' : !applies ? 'na' : value ? 'on' : 'off';
  const usable = state === 'on' || state === 'off';
  $(input).checked = state === 'on';
  $(input).disabled = !usable;
  $(row).classList.toggle('on', state === 'on');
  $(row).classList.toggle('na', !usable);
  $(row).dataset.state = state; // read by the tooltip
}

/** The tooltip for an "i": what the row does, and why it is greyed out if it is. */
function fillTip(btn) {
  const row = btn.dataset.tip; // the text to show (one row can have two: playlist or series)
  const [name, text, list] = TIPS[row];
  const tip = $('tip');
  tip.replaceChildren();
  const head = document.createElement('strong');
  head.textContent = name;
  const body = document.createElement('p');
  body.textContent = text;
  tip.append(head, body);
  if (list) {
    const ul = document.createElement('ul');
    for (const [term, what] of list) {
      const li = document.createElement('li');
      const b = document.createElement('b');
      b.textContent = term;
      li.append(b, `: ${what}`);
      ul.appendChild(li);
    }
    tip.appendChild(ul);
  }
  const { state } = btn.closest('.extra-row').dataset;
  const why = state === 'na' && row === 'timeleft-row' ? TIMELEFT_NA : TIP_STATE[state];
  if (why) {
    const note = document.createElement('p');
    note.className = 'tip-note';
    note.textContent = why;
    tip.appendChild(note);
  }
}

/** Shows the tooltip under the "i" (above it if there's no room), kept inside the popup. */
function showTip(btn) {
  const tip = $('tip');
  fillTip(btn);
  tip.hidden = false;
  btn.setAttribute('aria-describedby', 'tip');
  const b = btn.getBoundingClientRect();
  const row = btn.closest('.extra-row').getBoundingClientRect();
  const w = tip.offsetWidth;
  const h = tip.offsetHeight;
  const left = Math.max(8, Math.min(row.left, innerWidth - w - 8));
  const below = b.bottom + 8;
  const top = below + h <= innerHeight - 8 ? below : Math.max(8, b.top - h - 8);
  tip.style.left = `${left}px`;
  tip.style.top = `${top}px`;
}

function hideTip() {
  $('tip').hidden = true;
  for (const b of document.querySelectorAll('.info[aria-describedby]')) b.removeAttribute('aria-describedby');
}

function setupTips() {
  for (const btn of document.querySelectorAll('.info')) {
    btn.addEventListener('pointerenter', () => showTip(btn));
    btn.addEventListener('pointerleave', hideTip);
    btn.addEventListener('focus', () => showTip(btn));
    btn.addEventListener('blur', hideTip);
    // Inside a row's label: a click must not flip the switch.
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      if ($('tip').hidden) showTip(btn);
      else hideTip();
    });
  }
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('tip').hidden) { e.preventDefault(); hideTip(); } });
}

function renderLevel() {
  const site = scope();
  const current = P.current(settings, site);
  for (const r of document.querySelectorAll('input[name="level"]')) r.checked = r.value === current;
  const name = site && (S.SITES[site] || site);
  $('scope-note').textContent = !settings.enabled
    ? 'Off on every site'
    : current === 'off'
      ? `Off on ${name} only`
      : site
        ? `Settings saved for ${name}`
        : '';
  const custom = current === 'custom';
  $('custom-note').hidden = !custom;
  $('levels').classList.toggle('custom', custom); // the four levels greyed out, as on the settings page
  if (custom) {
    const base = baseLevel();
    const diffs = [...new Set(P.differences(settings, base.id).map(fieldName))];
    // One line; what changed is in the tooltip.
    $('custom-text').textContent = `Custom, based on ${base.name}.`;
    $('custom-note').title = `Changed: ${diffs.join(', ')}`;
    $('custom-reset').textContent = `Reset to ${base.name}`;
  }
  // Switches sit on top of a level; with nothing shown (Blackout) they have nothing to do.
  const d = settings.display;
  renderExtra('timeleft-row', 'showTimeLeft', d.showTimeLeft !== false, P.hasTimeLeft(settings));
  renderExtra('color-row', 'colorCode', d.colorCode, P.showsLengths(settings));
  renderExtra('decoy-row', 'decoy', d.decoy, P.showsLengths(settings));
  // Video type hiding: only where there's a right column (sites with channels).
  $('type-row').hidden = !scope() || !Obf.sites.has(scope(), 'channels');
  if (!$('type-row').hidden) renderExtra('type-row', 'typeHiding', settings.rules.mode === 'auto', true);
  // Playlist hiding, last on the left: where the site has playlists (or series).
  $('playlist-row').hidden = !scope() || !Obf.sites.has(scope(), 'leaks', 'playlists');
  if (!$('playlist-row').hidden) {
    const series = Obf.sites.get(scope()).template === 'streaming';
    const name = series ? 'Series length hiding' : 'Playlist hiding';
    $('playlist-name').textContent = name;
    $('playlist-row').querySelector('.info').dataset.tip = series ? 'series-row' : 'playlist-row';
    $('playlist-row').querySelector('.info').setAttribute('aria-label', `About ${name.toLowerCase()}`);
    $('playlist-settings').title = `${name} settings`;
    $('playlist-settings').setAttribute('aria-label', `${name} settings`);
    renderExtra('playlist-row', 'playlistHiding', settings.leaks.playlists !== false, true);
  }
}

function render() {
  settings = S.forSite(raw, scope());
  // Not on a site we work on: each site has its own level, so there's none to pick here.
  document.body.classList.toggle('nosite', !scope());
  Obf.sites.applyTheme(document.documentElement, scope()); // the site's own colours
  const on = P.isOn(settings, scope());
  renderLevel();
  // Off shows the site as it normally looks.
  preview(on ? settings : { ...settings, enabled: false });
  $('enabled').checked = settings.enabled;
  $('main').classList.toggle('off', !on);
  $('main').classList.toggle('all-off', !settings.enabled);
  // The bar is per site, like the switches above it, and the same at every level. A site
  // that can't draw a style doesn't offer it.
  const site = scope();
  for (const o of $('progressBar').options) o.hidden = o.disabled = !!site && !Obf.sites.has(site, 'bar', o.value);
  const bar = S.barToggle(settings.player) ? 'off' : settings.player.progressBar;
  $('progressBar').value = !site || Obf.sites.has(site, 'bar', bar) ? bar : 'off';
  $('progressBar').disabled = !on;
  $('bar-row').classList.toggle('on', on && $('progressBar').value !== 'off');
  $('bar-row').classList.toggle('na', !on);
  $('bar-row').dataset.state = on ? '' : 'disabled';

  renderPage(on);
}

/** Shows a picture from the page (https only), or nothing if there is none or it fails to load. */
function picture(img, url) {
  const src = typeof url === 'string' && url.startsWith('https://') ? url : '';
  if (img.dataset.src === src) return;
  img.dataset.src = src;
  img.hidden = true;
  if (!src) return img.removeAttribute('src');
  img.onload = () => { img.hidden = false; };
  img.onerror = () => { img.hidden = true; };
  img.src = src;
}

/** The rule a channel has now: 'rules', 'never', or 'custom:<level>' ('custom:' = the site's level). */
function ruleOf(meta) {
  const custom = customEntry(meta);
  if (custom) return 'custom:' + (R.CHANNEL_LEVELS.includes(custom.level) ? custom.level : '');
  return isNever(meta) ? 'never' : 'rules';
}

const channelMeta = (ch) => ({ channel: ch.name, channelHandle: ch.handle, channelId: ch.id });

/** One row in "Channels on screen": picture, name, and a picker for its rule. */
function channelRow(ch) {
  const li = document.createElement('li');
  li.className = 'ch-row';
  li.dataset.key = ch.key;
  const img = document.createElement('img');
  img.className = 'avatar';
  img.alt = '';
  img.referrerPolicy = 'no-referrer';
  img.hidden = true;
  const name = document.createElement('span');
  name.className = 'ch-name';
  const sel = document.createElement('select');
  const add = (parent, value, text) => parent.appendChild(new Option(text, value));
  add(sel, 'rules', 'Site rules');
  const group = document.createElement('optgroup');
  group.label = 'Custom rules: always hidden at';
  for (const id of R.CHANNEL_LEVELS) add(group, 'custom:' + id, `Custom: ${P.byId(id).name}`);
  sel.appendChild(group);
  add(sel, 'never', 'Never hide');
  sel.addEventListener('change', () => {
    const [rule, level] = sel.value.split(':');
    setChannelRule(rule, level || undefined, channelMeta(li.__ch));
  });
  li.append(img, name, sel);
  return li;
}

function fillChannelRow(li, ch) {
  li.__ch = ch;
  picture(li.querySelector('img'), ch.avatar);
  const name = li.querySelector('.ch-name');
  name.textContent = ch.name;
  name.title = [ch.name, ch.handle !== ch.name && ch.handle, ch.videos > 0 && `${ch.videos} video${ch.videos === 1 ? '' : 's'} on screen`].filter(Boolean).join(' · ');
  const sel = li.querySelector('select');
  sel.setAttribute('aria-label', `Rule for ${ch.name}`);
  const rule = ruleOf(channelMeta(ch));
  // A channel set to "the site's level" on the settings page keeps that choice here.
  let own = sel.querySelector('option[value="custom:"]');
  if (rule === 'custom:' && !own) sel.querySelector('optgroup').prepend((own = new Option("Custom: site's level", 'custom:')));
  if (rule !== 'custom:' && own) own.remove();
  if (sel.value !== rule) sel.value = rule;
  li.dataset.rule = rule.split(':')[0];
}

/** "Channels on screen": rows are kept (and only moved) as the page scrolls. */
function renderChannels() {
  const list = state && state.channels;
  $('channels-card').hidden = !Array.isArray(list);
  if (!Array.isArray(list)) return;
  $('channels-count').textContent = list.length ? String(list.length) : '';
  $('channels-empty').hidden = list.length > 0;
  const box = $('channel-list');
  const rows = new Map([...box.children].map((li) => [li.dataset.key, li]));
  const order = list.map((ch) => {
    const li = rows.get(ch.key) || channelRow(ch);
    fillChannelRow(li, ch);
    return li;
  });
  if (order.length !== box.children.length || order.some((li, i) => box.children[i] !== li)) box.replaceChildren(...order);
}

/** Live updates of the channels on screen while the popup is open. */
function connectChannels() {
  if (tabId == null) return;
  try {
    const port = chrome.tabs.connect(tabId, { name: 'obf-channels', frameId: 0 });
    port.onMessage.addListener((msg) => {
      if (!state || !msg || !('channels' in msg)) return;
      state.channels = msg.channels;
      renderChannels();
    });
    port.onDisconnect.addListener(() => void chrome.runtime.lastError); // no content script here
  } catch (_) {}
}

/** The right column: this video, then its channel (the level and switches are on the left). */
function renderPage(on) {
  $('unsupported').hidden = !!state;
  const meta = state && state.meta;
  const hasVideo = !!(meta && !meta.pending);
  renderChannels();
  // Sites without channels (Netflix, Prime Video, JioHotstar) have nothing else for a right column: one
  // narrow column, with this video under the level, and only while one is open.
  const compact = !!state && !Obf.sites.has(scope(), 'channels');
  document.body.classList.toggle('compact', compact);
  // A page of many videos shows its channels instead.
  $('video-card').hidden = !!(state && Array.isArray(state.channels) && !meta) || (compact && !meta);
  $('video').hidden = !meta;
  $('no-video').hidden = !state || !!meta;
  $('channel-rule').hidden = true;
  if (!meta) return;

  const d = state.decision || {};
  picture($('video-thumb'), state.thumbnail);
  $('video-title').textContent = meta.title || (meta.pending ? 'Loading…' : '');
  $('video-title').title = meta.title || '';
  const status = $('status');
  status.textContent = d.protect ? 'Length hidden' : 'Length shown';
  status.className = 'pill ' + (d.protect ? 'on' : 'off');
  status.title = d.reason || ''; // which rule decided, on hover

  const reveal = $('reveal');
  // Off on this site still hides channels with custom rules, so this can show then too.
  reveal.hidden = !hasVideo || !settings.enabled || (!d.protect && !state.revealed);
  // Short, with an eye; what it does in full on hover.
  const full = state.revealed ? 'Hide its length again' : 'Show the length of this video only';
  reveal.replaceChildren(ObfPreview.icon(state.revealed ? 'blackout' : 'peek'), state.revealed ? 'Hide length' : 'Show length');
  reveal.title = full;
  reveal.setAttribute('aria-label', full);

  // Films and series (Netflix, Prime Video, JioHotstar) have no channel to set.
  const ch = meta.channel;
  if (!hasVideo || !ch || !Obf.sites.has(scope(), 'channels')) return;
  $('channel-rule').hidden = false;
  picture($('channel-avatar'), state.avatar);
  $('channel-name').textContent = ch;
  $('channel-name').title = ch;
  const custom = customEntry(meta);
  const rule = custom ? 'custom' : isNever(meta) ? 'never' : 'rules';
  for (const r of document.querySelectorAll('input[name="channel"]')) r.checked = r.value === rule;
  $('channel-levels').hidden = rule !== 'custom';
  const level = custom && P.byId(custom.level);
  for (const r of document.querySelectorAll('input[name="channel-level"]')) r.checked = !!level && r.value === level.id;
  $('channel-help').textContent =
    rule === 'custom' ? CHANNEL_HELP.custom(level) : rule === 'rules' && !on ? CHANNEL_HELP.rulesOff : CHANNEL_HELP[rule];
}

async function refreshState() {
  // Content scripts react to storage changes; give them a beat before asking.
  await new Promise((r) => setTimeout(r, 60));
  state = await askTab('obf:state');
  render();
}

/**
 * Right after a page loads, YouTube may not have the video's details or the creator's picture
 * yet. Ask again a few times until they are there.
 */
async function settle() {
  for (let i = 0; i < 12; i++) {
    const meta = state && state.meta;
    if (!meta || (!meta.pending && state.avatar && state.thumbnail) || !Obf.sites.has(scope(), 'channels')) return;
    await new Promise((r) => setTimeout(r, 500));
    const next = await askTab('obf:state');
    if (!next) return;
    state = next;
    render();
  }
}

async function init() {
  buildLevels();
  preview = ObfPreview.mount({ thumbs: $('preview-thumbs'), frames: $('preview-frames') });
  raw = await S.load();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab ? tab.id : null;
  tabSite = tab && tab.url ? siteFromUrl(tab.url) : null;
  state = await askTab('obf:state');
  render();
  connectChannels();
  settle();

  $('enabled').addEventListener('change', async (e) => {
    await setting('enabled', e.target.checked);
    await refreshState();
  });
  $('decoy').addEventListener('change', async (e) => {
    await setting('display.decoy', e.target.checked);
    render();
  });
  $('typeHiding').addEventListener('change', async (e) => {
    await setting('rules.mode', e.target.checked ? 'auto' : 'always');
    render();
  });
  $('playlistHiding').addEventListener('change', async (e) => {
    await setting('leaks.playlists', e.target.checked);
    render();
  });
  $('showTimeLeft').addEventListener('change', async (e) => {
    await setting('display.showTimeLeft', e.target.checked);
    render();
  });
  $('colorCode').addEventListener('change', async (e) => {
    await setting('display.colorCode', e.target.checked);
    render();
  });
  $('progressBar').addEventListener('change', async (e) => {
    await persist(S.setPath(settings, 'player.progressBar', e.target.value));
    render();
  });
  $('reveal').addEventListener('click', async () => {
    state = await askTab(state.revealed ? 'obf:unreveal' : 'obf:reveal');
    render();
  });
  for (const r of document.querySelectorAll('input[name="channel"]')) {
    r.addEventListener('change', () => setChannelRule(r.value));
  }
  $('custom-reset').addEventListener('click', async () => {
    await persist(P.apply(settings, baseLevel().id));
    await refreshState();
  });
  // Settings open on this site's tab, so changes there apply to the site you're on.
  /** Opens this site's settings, at a section if given (e.g. '#s-rules'). */
  const openSettings = (hash = '') => {
    const site = scope();
    if (!site) return chrome.runtime.openOptionsPage();
    chrome.tabs.create({ url: chrome.runtime.getURL(`src/ui/options.html?site=${site}${hash}`) });
    window.close();
  };
  $('open-options').addEventListener('click', () => openSettings());
  // Custom: straight to the settings that made it Custom.
  $('custom-edit').addEventListener('click', () => openSettings('#s-level'));
  $('type-settings').addEventListener('click', (e) => {
    e.preventDefault(); // inside the row's label: don't flip the switch
    openSettings('#s-rules');
  });
  $('playlist-settings').addEventListener('click', (e) => {
    e.preventDefault();
    openSettings('#s-playlists');
  });

  S.onChange((next) => {
    raw = next;
    render();
  });
}

init();
