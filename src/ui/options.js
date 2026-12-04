const S = Obf.settings;
const P = Obf.presets;
const AT = Obf.abstractTime;
const T = Obf.timestamps;
const SITES = Obf.sites;
const $ = (id) => document.getElementById(id);

// Thumbnails and hover-to-peek live under "Advanced Obfuscation Settings"; the playlist
// settings have a section of their own (PLAYLIST_LEAKS, under "Playlist hiding").
// [key, title, what you see with it on, what you see with it off]: the row's description
// follows its switch.
const LEAKS = [
  ['thumbnailProgress', 'Hide the watched bar on thumbnails',
    'No red bar under any thumbnail, so how far you got can\'t be measured against the length.',
    'The red bar under a thumbnail shows how far you got. Against the whole bar, that tells the length.'],
  ['chapters', 'Hide chapters',
    'No chapter titles or lists in the player, under the video or on cards (on Twitch, the games played).',
    'Chapter titles and lists show (on Twitch, the games played). A chapter called "Final" says where the end is.'],
  ['heatmap', 'Hide the "Most replayed" graph',
    'No bumps above the bar marking the big moments.',
    'The bumps above the bar show where the big moments are.'],
  ['commentTimestamps', 'Hide timestamps in comments',
    'In "1:32:10 that goal!!" the time reads "⏱ ••:••". The comment stays, and the link still jumps there.',
    'Times in comments show, so "1:32:10 that goal!!" gives away the length and what happens.'],
  ['descriptionTimestamps', 'Hide timestamps in the description',
    'Times like "1:02:13 Final" read "⏱ ••:••". The text stays, and the link still jumps there.',
    'Times in the description show, often a chapter list down to the last one.'],
  ['transcript', 'Hide transcript times',
    'The lines of the transcript show without their times.',
    'Each line of the transcript shows its time; the last one is the length.'],
  ['endScreen', 'Hide end-screen cards',
    'The videos that pop up over the last 5–20 seconds wait until the video has ended.',
    'Videos pop up over the last 5–20 seconds, a sign the end is near.'],
];
const PLAYLIST_LEAKS = [
  ['playlistPosition', 'Hide playlist length', 'Shows "3 / ?" instead of "3 / 86", and hides "86 videos" on playlist pages.'],
];

// The same switches in a site's own words, where they mean something else there: on
// Netflix and Prime Video the playlist switches shape a series (content/series.js).
const SERIES_WORDING = {
  playlistPosition: ['Hide the number of seasons', 'Shows "? Seasons" instead of "5 Seasons", drops "(8 Episodes)" from season names, and the season picker lists no season after the one you\'re on ("Show the next season" lists one more).'],
  playlistUpcoming: ['Upcoming episodes listed', 'A series\' episode list normally runs down to the finale.'],
};
const LEAK_WORDING = { netflix: SERIES_WORDING, prime: SERIES_WORDING, hotstar: SERIES_WORDING };

const FIELD_NAMES = {
  'display.thumbnails': 'thumbnail lengths',
  'display.playerTotal': 'player length',
  'display.timeLeft': 'time left',
  'player.showElapsed': 'elapsed time',
};
const fieldName = (path) => FIELD_NAMES[path] || 'leak: ' + path.split('.').pop().replace(/[A-Z]/g, (c) => ' ' + c.toLowerCase());

let raw; // settings as stored, with every site's own copy
let settings; // as the chosen site sees them (S.forSite); what this page shows and edits
// Which site the per-site sections change. Every site has its own settings, starting from
// its defaults; there is no shared default to edit.
let scope = (() => {
  const p = new URLSearchParams(location.search).get('site');
  return p in S.SITES ? p : 'youtube';
})();
const site = () => scope;
// Which page is showing: 'general' (every site) or 'sites' (the site picked in the side panel).
// Opened for a site (the popup's gear does that) it starts on Websites.
let view = (() => {
  const q = new URLSearchParams(location.search);
  const p = q.get('page');
  return p === 'general' || p === 'sites' ? p : q.has('site') ? 'sites' : 'general';
})();
const siteName = () => S.SITES[scope];
let savedTimer = 0;
let preview = null;
let jsonDirty = false;

function switchRow(path, title, help) {
  const label = document.createElement('label');
  label.className = 'row';
  label.innerHTML = `<span><strong></strong><br><span class="muted small"></span></span>
    <span class="switch"><input type="checkbox"><span></span></span>`;
  label.querySelector('input').dataset.path = path;
  label.querySelector('strong').textContent = title;
  const helpEl = label.querySelector('.small');
  if (help) {
    helpEl.textContent = help;
  } else {
    helpEl.previousElementSibling.remove(); // the <br>
    helpEl.remove();
  }
  return label;
}

// ---------------------------------------------------------------- build

function buildLevels() {
  const box = $('level-cards');
  for (const p of P.LEVELS) {
    const label = document.createElement('label');
    label.className = 'level-card';
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'level';
    input.value = p.id;
    input.setAttribute('aria-label', `${p.name}, level ${p.level} of ${P.PRESETS.length}`);
    const face = document.createElement('span');
    face.className = 'level-card-face';
    const top = document.createElement('span');
    top.className = 'level-card-top';
    const name = document.createElement('strong');
    name.textContent = p.name;
    const pips = document.createElement('span');
    pips.className = 'pips';
    for (let i = 1; i <= P.PRESETS.length; i++) {
      const pip = document.createElement('i');
      if (i <= p.level) pip.className = 'on';
      pips.appendChild(pip);
    }
    top.append(ObfPreview.icon(p.id), name, pips);
    const tag = document.createElement('span');
    tag.className = 'level-card-tag';
    tag.textContent = p.tagline;
    const desc = document.createElement('span');
    desc.className = 'muted small';
    desc.textContent = p.description;
    face.append(top, tag, desc);
    label.append(input, face);
    box.appendChild(label);
    input.addEventListener('change', () => persist(P.choose(settings, p.id, site())));
  }
}

function build() {
  buildLevels();
  const sites = $('sites');
  for (const [id, name] of Object.entries(S.SITES)) {
    const note = SITES.get(id).experimental ? 'Experimental: this site changes its pages often.' : '';
    const row = switchRow(`sites.${id}`, name, note);
    // A way into that site's own settings, next to its switch.
    const end = document.createElement('span');
    end.className = 'site-row-end';
    const link = document.createElement('button');
    link.type = 'button';
    link.className = 'site-link';
    link.textContent = 'Settings';
    link.setAttribute('aria-label', `Settings for ${name}`);
    link.addEventListener('click', (e) => {
      e.preventDefault();
      openSite(id);
    });
    const sw = row.querySelector('.switch');
    sw.replaceWith(end);
    end.append(link, sw);
    sites.appendChild(row);
  }
  const leaks = $('leaks');
  const leakRow = (box) => ([key, title, help, offHelp]) => {
    const row = switchRow(`leaks.${key}`, title, help);
    row.dataset.needs = `leaks:${key}`;
    row.dataset.leak = key;
    if (offHelp) Object.assign(row.dataset, { on: help, off: offHelp });
    box.appendChild(row);
  };
  LEAKS.forEach(leakRow(leaks));
  // Playlists (seasons and episodes on streaming sites): their own section, "Playlist hiding".
  const playlists = $('playlist-rows');
  PLAYLIST_LEAKS.forEach(leakRow(playlists));

  const upcoming = document.createElement('div');
  upcoming.className = 'row';
  upcoming.dataset.needs = 'leaks:playlistUpcoming';
  upcoming.dataset.leak = 'playlistUpcoming';
  upcoming.innerHTML = `<span><strong>Upcoming videos listed in a playlist</strong><br><span class="muted small">
      The playlist panel and playlist pages normally list every part, down to the "… FINALE".</span></span>
    <select data-path="leaks.playlistUpcoming" data-type="int" aria-label="Upcoming playlist videos to list">
      <option value="0">None</option><option value="1">Next 1</option><option value="3">Next 3</option>
      <option value="5">Next 5</option><option value="-1">All (don't hide)</option>
    </select>`;
  playlists.appendChild(upcoming);

  const tbody = $('cats');
  S.YT_CATEGORIES.forEach((cat, i) => {
    const tr = document.createElement('tr');
    // One column per level, least to most hidden (Obf.rules.CATEGORY_LISTS).
    tr.innerHTML = `<td></td>${Obf.rules.CATEGORY_LISTS
      .map(([, level]) => `<td><input type="radio" name="cat-${i}" value="${level}" data-cat="${i}"></td>`)
      .join('')}`;
    tr.firstChild.textContent = cat;
    for (const input of tr.querySelectorAll('input')) input.setAttribute('aria-label', `${cat}: ${Obf.rules.LEVEL_NAMES[input.value]}`);
    tbody.appendChild(tr);
  });

  $('timeleft-icon').appendChild(ObfPreview.icon('timeleft'));
  $('type-icon').appendChild(ObfPreview.icon('type'));
  $('playlist-icon').appendChild(ObfPreview.icon('playlist'));
  $('color-icon').appendChild(ObfPreview.icon('color'));
  $('decoy-icon').appendChild(ObfPreview.icon('decoy'));
  $('bar-icon').appendChild(ObfPreview.icon('bar'));
  preview = ObfPreview.mount({ thumbs: $('preview-thumbs'), frames: $('preview-frames') });
}

// ---------------------------------------------------------------- generic binding

function read(input) {
  const type = input.dataset.type;
  // The "Video type hiding" switch stands for rules.mode: on = 'auto', off = 'always'.
  if (type === 'mode') return input.checked ? 'auto' : 'always';
  if (input.type === 'checkbox') return input.checked;
  if (input.type === 'number' || input.type === 'range' || type === 'int' || type === 'float') return Number(input.value);
  if (type === 'lines') return input.value.split('\n').map((s) => s.trim()).filter(Boolean);
  return input.value;
}

function write(input, value) {
  if (document.activeElement === input && !['checkbox', 'radio', 'range'].includes(input.type)) return;
  const type = input.dataset.type;
  if (type === 'mode') input.checked = value === 'auto';
  else if (input.type === 'checkbox') input.checked = !!value;
  else if (input.type === 'radio') input.checked = input.value === value;
  else if (type === 'lines') input.value = value.join('\n');
  else input.value = String(value);
}

// ---------------------------------------------------------------- bucket editors

const UNITS = {
  min: { scale: 60, suffix: 'min', step: 'any', placeholder: 'no limit' },
  '%': { scale: 0.01, suffix: '%', step: 1, placeholder: 'rest' },
};

/** Rows of "Up to [N] min → [label] ×", for durationLabels / timeLeftLabels / acts. */
function renderBuckets(box) {
  if (box.contains(document.activeElement)) return; // don't yank inputs from under the cursor
  const path = box.dataset.buckets;
  const unit = UNITS[box.dataset.unit];
  const list = S.getPath(settings, path);
  box.textContent = '';
  list.forEach((b, i) => {
    const row = document.createElement('div');
    row.className = 'bucket';
    const max = document.createElement('input');
    max.type = 'number';
    max.min = '0';
    max.step = String(unit.step);
    max.placeholder = unit.placeholder;
    max.value = b.max == null ? '' : String(+(b.max / unit.scale).toFixed(2));
    max.setAttribute('aria-label', `Row ${i + 1}: up to (${unit.suffix})`);
    const lab = document.createElement('input');
    lab.type = 'text';
    lab.value = b.label;
    lab.setAttribute('aria-label', `Row ${i + 1}: label`);
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'icon-btn';
    del.textContent = '×';
    del.setAttribute('aria-label', `Remove row ${i + 1}`);
    del.addEventListener('click', () => {
      row.remove();
      commitBuckets(box, { rebuild: true });
    });
    const upTo = document.createElement('span');
    upTo.className = 'muted small';
    upTo.textContent = 'Up to';
    const suffix = document.createElement('span');
    suffix.className = 'muted small';
    suffix.textContent = `${unit.suffix} →`;
    row.append(upTo, max, suffix, lab, del);
    for (const inp of [max, lab]) inp.addEventListener('change', () => commitBuckets(box));
    box.appendChild(row);
  });
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'btn add-row';
  add.textContent = 'Add row';
  add.addEventListener('click', () => commitBuckets(box, { rebuild: true, extra: { max: null, label: 'New label' } }));
  box.appendChild(add);
}

/** Saves an editor from what's on screen (so unsaved edits in other rows aren't lost). */
function commitBuckets(box, { rebuild = false, extra = null } = {}) {
  const unit = UNITS[box.dataset.unit];
  const rows = [...box.querySelectorAll('.bucket')].map((row) => {
    const [max, label] = row.querySelectorAll('input');
    const n = parseFloat(max.value);
    return { max: Number.isFinite(n) && n > 0 ? Math.round(n * unit.scale * 1000) / 1000 : null, label: label.value.trim() };
  });
  if (extra) rows.push(extra);
  // Keep rows in the order they apply, "no limit" last.
  rows.sort((a, b) => (a.max ?? Infinity) - (b.max ?? Infinity));
  persist(S.setPath(settings, box.dataset.buckets, rows), { rebuild });
}

// ---------------------------------------------------------------- examples

function examples() {
  const d = settings.display;
  const cfg = { ...settings.player, ...d };
  const samples = ObfPreview.SAMPLES;
  const show = (style, s) => AT.formatDuration(s.secs, style, d, s.key);
  const list = (style) => {
    if (style === 'hidden') return 'Nothing is shown.';
    return samples.map((s) => `${T.formatClock(s.secs)} → ${show(style, s) || '(nothing)'}`).join('   ');
  };
  const out = {
    thumbnails: list(d.thumbnails),
    playerTotal: list(d.playerTotal),
    timeLeft: (() => {
      if (d.timeLeft === 'off') return 'Nothing is shown.';
      if (d.showTimeLeft === false) return 'Hidden: the Time left switch is off.';
      const total = samples[1].secs;
      return [0.1, 0.5, 0.95]
        .map((f) => {
          const t = Math.round(total * f);
          return `at ${T.formatClock(t)} of ${T.formatClock(total)} → ${AT.formatTimeLeft(t, total, d.timeLeft, cfg, samples[1].key) || '(nothing)'}`;
        })
        .join('   ');
    })(),
    rounding: [252, 1427, 5525].map((s) => `${T.formatClock(s)} → ${AT.roundedText(s, d.rounding)}`).join('   '),
  };
  for (const el of document.querySelectorAll('[data-example]')) el.textContent = out[el.dataset.example] || '';

  renderDecoyRange(d);
  renderLegend(d);
  const demo = $('decoy-demo');
  demo.textContent = '';
  const real = samples[1].secs;
  const keys = ['a', 'b', 'c', 'd', 'e', 'f'];
  const line1 = document.createElement('div');
  line1.textContent = `A ${T.formatClock(real)} video could show as: ${keys
    .map((k) => T.formatClock(AT.decoySeconds(real, 'demo-' + k, d)))
    .join(', ')}`;
  demo.appendChild(line1);
  if (d.decoyDrift) {
    const line2 = document.createElement('div');
    const marks = [0, 300, 600, 900, 1200];
    line2.textContent = `While watching one: ${marks
      .map((t) => `at ${T.formatClock(t)} it says ${T.formatClock(Math.max(t, AT.decoySeconds(real, 'demo-a', d, t)))}`)
      .join(', ')}`;
    demo.appendChild(line2);
  }
}

/** The two-handle slider: fills the track between the handles and spells the range out. */
function renderDecoyRange(d) {
  const [lo, hi] = AT.decoyRange(d);
  const box = $('decoy-range');
  box.style.setProperty('--lo', lo / 0.9);
  box.style.setProperty('--hi', hi / 0.9);
  const pct = (v) => Math.round(v * 100);
  $('decoy-range-out').textContent = lo === hi ? `off by ${pct(hi)}%` : `off by ${pct(lo)}–${pct(hi)}%`;
}

/** Which colour each word gets, in the chosen scheme (shown even while the switch is off). */
function renderLegend(d) {
  const box = $('color-legend');
  box.textContent = '';
  const cfg = { ...d, colorCode: true };
  for (const [title, buckets] of [['Length', d.durationLabels], ['Time left', d.timeLeftLabels]]) {
    const row = document.createElement('div');
    row.className = 'legend-row';
    const name = document.createElement('span');
    name.textContent = title;
    row.appendChild(name);
    let lower = 0;
    for (const b of [...buckets].sort((x, y) => (x.max || Infinity) - (y.max || Infinity))) {
      const color = AT.bucketColor(lower, buckets, cfg);
      lower = b.max || lower;
      if (!color || !String(b.label || '').trim()) continue;
      const pill = document.createElement('span');
      pill.className = 'pill';
      pill.textContent = b.label;
      pill.style.background = color.bg;
      pill.style.color = color.fg;
      row.appendChild(pill);
    }
    box.appendChild(row);
  }
}

// ---------------------------------------------------------------- render

function renderChips(listName) {
  const ul = $(listName);
  ul.textContent = '';
  if (!settings.rules) return;
  const list = settings.rules[listName];
  if (!list.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'None yet. You can also add the current channel from the toolbar popup.';
    ul.appendChild(li);
    return;
  }
  list.forEach((entry, i) => {
    const li = document.createElement('li');
    li.textContent = entry.name;
    // Custom rules: the channel's own level.
    if (listName === 'alwaysChannels') {
      const sel = document.createElement('select');
      sel.className = 'chip-level';
      sel.setAttribute('aria-label', `Level for ${entry.name}`);
      for (const [value, text] of [['', "Site's level"], ...Obf.rules.CHANNEL_LEVELS.map((id) => [id, P.byId(id).name])]) sel.add(new Option(text, value));
      sel.value = Obf.rules.CHANNEL_LEVELS.includes(entry.level) ? entry.level : '';
      sel.addEventListener('change', () => {
        const next = structuredClone(settings.rules.alwaysChannels);
        if (sel.value) next[i].level = sel.value;
        else delete next[i].level;
        persist(S.setPath(settings, 'rules.alwaysChannels', next));
      });
      li.appendChild(sel);
    }
    const x = document.createElement('button');
    x.type = 'button';
    x.textContent = '×';
    x.setAttribute('aria-label', `Remove ${entry.name}`);
    x.addEventListener('click', () => {
      const next = settings.rules[listName].filter((_, j) => j !== i);
      persist(S.setPath(settings, `rules.${listName}`, next));
    });
    li.appendChild(x);
    ul.appendChild(li);
  });
}

function renderLevel() {
  const current = P.current(settings, site());
  const onHere = P.isOn(settings, site());
  for (const r of document.querySelectorAll('input[name="level"]')) r.checked = r.value === current;
  const base = P.byId(settings.preset) || P.byId('blackout');
  const custom = current === 'custom';
  $('custom-note').hidden = !custom;
  $('level-cards').classList.toggle('custom', custom);
  // Switches sit on top of a level; with nothing shown (Blackout, or Off) they have nothing to do.
  const d = settings.display;
  const extra = (card, input, helpId, value, applies, help, why) => {
    const usable = onHere && applies;
    const on = usable && value;
    $(input).disabled = !usable;
    if (!usable) $(input).checked = false;
    $(card).classList.toggle('on', on);
    $(card).classList.toggle('na', !usable);
    $(helpId).textContent = !settings.enabled
      ? 'Obfuscator is off. Pick a level to use this.'
      : !onHere
        ? `Off on ${siteName()}. Pick a level to use this.`
        : applies ? help : why;
    return on;
  };
  const noLengths = 'No lengths are shown at this level. Pick Rounding or Vague to use this.';
  const timeLeftOn = extra('timeleft-master', 'showTimeLeft', 'timeleft-help', d.showTimeLeft !== false, P.hasTimeLeft(settings),
    'Shows how much of the video is left next to the player clock, in the style set under "Advanced Obfuscation Settings". Turn it off to keep the level but drop time left.',
    'This level shows no time left. Pick Rounding or Vague to use this.');
  const colorOn = extra('color-master', 'colorCode', 'color-help', d.colorCode, P.showsLengths(settings),
    'Lengths are tinted by how long they are: light green for short, then green, amber, and red for very long. Works with any level that shows lengths.', noLengths);
  const decoyOn = extra('decoy-master', 'decoy', 'decoy-help', d.decoy, P.showsLengths(settings),
    'Every length shown is believable but wrong: sometimes shorter, sometimes longer, and it can change while you watch. Works with any level that shows lengths.', noLengths);
  renderBar(onHere);
  const name = current === 'off' ? 'Off' : custom ? `Custom (${base.name})` : P.byId(current).name;
  const timeLeftOff = onHere && P.hasTimeLeft(settings) && !timeLeftOn;
  $('preview-level').textContent = name + (timeLeftOff ? ', no time left' : '') + (colorOn ? ' + Colour' : '') + (decoyOn ? ' + Subversion' : '');
  if (custom) {
    $('custom-base').textContent = base.name;
    $('custom-diffs').textContent = [...new Set(P.differences(settings, base.id).map(fieldName))].join(', ');
    $('custom-reset').textContent = `Reset to ${base.name}`;
  }
}

// What the bar looks like with each style. Sites whose player can't be seeked by a script
// (no Padded bar) get their own words for Off and Normal.
const BAR_TEXT = {
  off: 'Off: no bar, only the skip buttons. A button in the player shows a Padded bar when you want one.',
  fuzzy: 'Padded: the bar pretends the video is longer than it is, by a different amount per video, so it ends somewhere in the middle, never at the right edge.',
  decoy: 'Subversion: the bar is drawn against a wrong length, shorter or longer than the video. It may fill up early and pulse ("overtime"), or the video may end with the bar half-way.',
  native: 'Normal: the site\'s own bar. Length leaks are still hidden.',
};
const BAR_TEXT_NO_SEEK = {
  off: 'Off: the site\'s bar is hidden. Its player doesn\'t let Obfuscator draw a bar of its own, so seek with the player\'s buttons and arrow keys.',
  native: 'Normal: the site\'s own bar, which shows how far through the video you are.',
};

/** The progress bar card: its style, whatever the level, and what that style looks like. */
function renderBar(onHere) {
  const select = $('progressBar');
  for (const o of select.options) o.disabled = o.hidden;
  const value = settings.player.progressBar;
  const text = (!SITES.has(site(), 'bar', 'fuzzy') && BAR_TEXT_NO_SEEK[value]) || BAR_TEXT[value] || BAR_TEXT.off;
  $('bar-help').textContent = text;
  $('bar-master').classList.toggle('on', onHere && value !== 'off');
}

/**
 * display settings with the slider's current positions. The handle being moved wins:
 * it pushes the other one along rather than crossing it.
 */
function decoyDraft(moved) {
  let lo = Number($('decoy-min').value);
  let hi = Number($('decoy-max').value);
  if (moved.id === 'decoy-min') hi = Math.max(hi, lo, 0.05);
  else {
    hi = Math.max(hi, 0.05);
    lo = Math.min(lo, hi);
  }
  $('decoy-min').value = lo;
  $('decoy-max').value = hi;
  return { ...settings.display, decoyMin: lo, decoyMax: hi };
}

/** Shows General or Websites, and keeps the address in step so a reload stays there. */
function showView(next) {
  view = next;
  document.body.dataset.view = view;
  renderTheme();
  for (const tab of document.querySelectorAll('[role="tab"][data-view]')) {
    const on = tab.dataset.view === view;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
  }
  history.replaceState(null, '', (view === 'sites' ? `?site=${scope}` : '?page=general') + location.hash);
}

/** Websites, with the given site picked. */
function openSite(id) {
  scope = id;
  showView('sites');
  render();
  window.scrollTo(0, 0);
}

/** The site picker, its explanation, and the site name on per-site section headings. */
function renderScope() {
  $('scope').value = scope;
  const own = S.hasOwn(raw, site());
  $('scope-help').textContent = own
    ? `${siteName()} has your own level and switches. Changes here apply to ${siteName()} only.`
    : `${siteName()} is on its default settings. Changes here apply to ${siteName()} only.`;
  $('scope-reset').hidden = !own;
  $('scope-reset').textContent = `Reset ${siteName()} to its defaults`;
  for (const el of document.querySelectorAll('[data-scope-chip]')) {
    el.textContent = S.SITES[scope];
    el.title = `Only for ${S.SITES[scope]}`;
  }
}

function renderJson(force) {
  if (jsonDirty && !force) return;
  $('json').value = JSON.stringify(raw, null, 2);
  jsonDirty = false;
}

/** Shows only what the chosen site has (data-needs="feature", "feature:item", "!…" for the opposite). */
function renderNeeds() {
  const id = site();
  for (const el of document.querySelectorAll('[data-needs]')) {
    const spec = el.dataset.needs;
    const not = spec.startsWith('!');
    const [feature, item] = spec.replace('!', '').split(':');
    el.hidden = SITES.has(id, feature, item) === not;
  }
  // The padding range belongs to the Padded style: shown under it only while it is picked.
  if (settings.player.progressBar !== 'fuzzy') $('fuzz-range').hidden = true;
  // Leak names in the chosen site's words (the first render keeps the general ones).
  for (const row of document.querySelectorAll('[data-leak]')) {
    const title = row.querySelector('strong');
    const help = row.querySelector('.small');
    if (!row.dataset.title) {
      row.dataset.title = title.textContent;
      row.dataset.help = help ? help.textContent : '';
    }
    const [t, h] = (LEAK_WORDING[id] && LEAK_WORDING[id][row.dataset.leak]) || [row.dataset.title, row.dataset.help];
    title.textContent = t;
    // Length leaks say what you see as the switch is now.
    const on = row.dataset.on && S.getPath(settings, `leaks.${row.dataset.leak}`);
    if (help) help.textContent = row.dataset.on ? (on ? row.dataset.on : row.dataset.off) : h;
  }
  // The playlist card, with a site's own heading; gone where there is none (Twitch).
  renderPlaylists();
  $('leaks-none').hidden = [...$('leaks').children].some((row) => !row.hidden);
  $('leaks').hidden = !$('leaks-none').hidden;
  $('leaks-intro').hidden = $('leaks').hidden;
}

// Playlist hiding, in the site's words: series on streaming sites (LEAK_WORDING).
const PLAYLIST_TEXT = {
  playlists: {
    title: 'Playlist hiding',
    intro: 'Hides how long a playlist is. The playlist only shows a few videos from your current position in the playlist (adjustable below).',
    on: 'On: playlist counts are hidden and lists stop a little past where you are.',
    off: 'Off: playlists show as normal.',
  },
  series: {
    title: 'Series length hiding',
    intro: 'Hides how many seasons and episodes a series has. The episode list only shows a few episodes from your current position in the series (adjustable below).',
    on: 'On: season counts are hidden and episode lists stop a little past where you are.',
    off: 'Off: seasons and episodes show as normal.',
  },
};

function renderPlaylists() {
  const text = PLAYLIST_TEXT[LEAK_WORDING[site()] ? 'series' : 'playlists'];
  const on = settings.leaks.playlists !== false;
  $('playlist-title').textContent = $('playlist-name').textContent = $('playlist-nav').textContent = text.title;
  $('playlist-intro').textContent = text.intro;
  $('playlist-help').textContent = on ? text.on : text.off;
  $('playlist-master').classList.toggle('on', on);
  $('playlist-rows').classList.toggle('off', !on);
}

// What video type hiding does, by the kind of site (its template in shared/sites.js).
const RULES_TEXT = {
  channels: {
    intro: (name) => `Hides a length only where it could spoil something, at a level of its own. It goes by the video's category first (e.g. Sports at Blackout, Education Off), then by words in the title ("tutorial", "review" Off; "highlights", "vs" Blackout). These override ${name}'s level.`,
    on: 'On: the rules below decide, video by video.',
    off: 'Off: every video is hidden. Channels above still come first.',
  },
  streaming: {
    intro: (name) => `${name} is films and series, so this starts off and every title is hidden. Turned on, trailers, recaps and extras show their length and everything else stays hidden.`,
    on: 'On: trailers, recaps and extras show their length.',
    off: 'Off: every title is hidden, trailers included.',
  },
};

/** Rules other than the channel lists that differ from the site's suggestions. */
function rulesChanged() {
  const def = SITES.defaultRules(site());
  return Object.keys(def).filter((k) => !k.endsWith('Channels') && JSON.stringify(def[k]) !== JSON.stringify(settings.rules[k]));
}

function renderRules() {
  const r = settings.rules;
  const def = SITES.get(site());
  const text = RULES_TEXT[def.template];
  $('rules-intro').textContent = text.intro(def.name);
  $('mode-help').textContent = r.mode === 'auto' ? text.on : text.off;
  $('rules-body').classList.toggle('always', r.mode !== 'auto');
  $('type-master').classList.toggle('on', r.mode === 'auto');
  renderChips('alwaysChannels');
  renderChips('neverChannels');
  S.YT_CATEGORIES.forEach((cat, i) => {
    // The first list it's in decides, as in rules.decide; in none, no column is picked.
    const hit = Obf.rules.CATEGORY_LISTS.find(([list]) => r[list].includes(cat));
    for (const radio of document.querySelectorAll(`input[name="cat-${i}"]`)) radio.checked = !!hit && radio.value === hit[1];
  });
  const level = P.byId(P.current(settings, site())) || null;
  $('unsure').options[0].textContent = `${def.name}'s level${level ? ` (${level.name})` : ''}`;
  const changed = rulesChanged();
  $('rules-reset').disabled = !changed.length;
  $('rules-defaults-help').textContent = changed.length
    ? `Changed from the suggestions for ${def.name}. Restoring them keeps your channel lists.`
    : `These are the suggested rules for ${def.name}.`;
}

/** Websites takes on the colours of the site picked; General keeps the usual ones. */
function renderTheme() {
  SITES.applyTheme(document.documentElement, view === 'sites' ? site() : null);
}

function render() {
  settings = S.forSite(raw, site());
  // The site's master switch is its "sites.<id>" switch, the same one General lists.
  $('site-master').dataset.path = `sites.${site()}`;
  $('site-master-name').textContent = `Obfuscator on ${siteName()}`;
  $('site-master-help').textContent = !settings.enabled
    ? 'Obfuscator is off on every site (General).'
    : settings.sites[site()] === false
      ? `Off: ${siteName()} looks as normal${SITES.has(site(), 'channels') ? ', except channels with custom rules' : ''}. Same as picking Off below, or its switch under General.`
      : ''; // on: just its name
  $('site-master-help').hidden = !$('site-master-help').textContent;
  // Site switched off: everything under its switch is greyed out (and still editable).
  document.body.classList.toggle('site-off', settings.sites[site()] === false);
  renderTheme();
  renderScope();
  renderNeeds();
  for (const input of document.querySelectorAll('[data-path]')) {
    write(input, S.getPath(settings, input.dataset.path));
  }
  renderLevel();
  renderRules();
  for (const box of document.querySelectorAll('[data-buckets]')) renderBuckets(box);
  $('drift-secs').disabled = !settings.display.decoyDrift;
  examples();
  // Off shows the site as it normally looks.
  preview(P.isOn(settings, site()) ? settings : { ...settings, enabled: false });
  renderJson(false);
}

/** Saves a changed view: per-site fields go to the chosen site, the rest is shared. */
async function persist(next, opts) {
  return persistRaw(S.commitSite(raw, site(), next), opts);
}

async function persistRaw(next, { rebuild = false } = {}) {
  raw = await S.save(next);
  // Adding/removing a row must redraw its editor even though focus (the button) is inside it.
  if (rebuild && document.activeElement && document.activeElement.closest('[data-buckets]')) document.activeElement.blur();
  render();
  flashSaved('Saved');
}

function flashSaved(text) {
  const saved = $('saved');
  saved.textContent = text;
  saved.style.opacity = 1;
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => (saved.style.opacity = 0), 1200);
}

// ---------------------------------------------------------------- JSON editor

function jsonStatus(text, bad) {
  const el = $('json-status');
  el.textContent = text;
  el.classList.toggle('bad', !!bad);
}

/** JSON with object keys sorted, for comparing settings regardless of key order. */
function canonical(v) {
  const sort = (x) =>
    Array.isArray(x) ? x.map(sort) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, sort(x[k])])) : x;
  return JSON.stringify(sort(v));
}

async function applyJson(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    jsonStatus(`Not valid JSON: ${e.message}`, true);
    return;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    jsonStatus('Expected a JSON object.', true);
    return;
  }
  // Same path as stored settings: upgrade old exports, then drop/repair anything invalid.
  const clean = S.merge(S.DEFAULTS, S.migrate({ version: S.SCHEMA_VERSION, ...parsed }));
  jsonDirty = false;
  await persistRaw(clean);
  renderJson(true);
  const fixedUp = canonical(clean) !== canonical({ version: S.SCHEMA_VERSION, ...parsed });
  jsonStatus(fixedUp ? 'Applied. Missing, unknown or invalid values were replaced with defaults (shown above).' : 'Applied.');
}

function wireJson() {
  $('json').addEventListener('input', () => {
    jsonDirty = true;
    jsonStatus('Unsaved changes.');
  });
  $('json-apply').addEventListener('click', () => applyJson($('json').value));
  $('json-revert').addEventListener('click', () => {
    renderJson(true);
    jsonStatus('');
  });
  $('json-copy').addEventListener('click', async () => {
    await navigator.clipboard.writeText(JSON.stringify(raw, null, 2));
    jsonStatus('Copied to clipboard.');
  });
  $('json-export').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(raw, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'obfuscator-settings.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  $('json-import').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (file) await applyJson(await file.text());
  });
}

// ---------------------------------------------------------------- wiring

function wire() {
  document.addEventListener('change', (e) => {
    const input = e.target;
    if (input.closest('[data-buckets]') || input.name === 'level' || input.id === 'json-import') return;
    if (input.dataset.path) {
      if (input.type === 'radio' && !input.checked) return;
      let value = read(input);
      if (input.type === 'number' || input.type === 'range') {
        if (!Number.isFinite(value)) return render();
        value = Math.min(Number(input.max) || Infinity, Math.max(Number(input.min) || 0, value));
      }
      let next = S.setPath(settings, input.dataset.path, value);
      if (input.dataset.path === 'player.fuzzMin' && value > next.player.fuzzMax) next = S.setPath(next, 'player.fuzzMax', value);
      if (input.dataset.path === 'player.fuzzMax' && value < next.player.fuzzMin) next = S.setPath(next, 'player.fuzzMin', value);
      if (input.dataset.path === 'display.decoyMin' || input.dataset.path === 'display.decoyMax') next = S.setPath(next, 'display', decoyDraft(input));
      persist(next);
    } else if (input.dataset.cat != null) {
      // Out of every level's list, into the one picked.
      const cat = S.YT_CATEGORIES[Number(input.dataset.cat)];
      let next = settings;
      for (const [list, level] of Obf.rules.CATEGORY_LISTS) {
        const rest = settings.rules[list].filter((c) => c !== cat);
        next = S.setPath(next, `rules.${list}`, level === input.value ? [...rest, cat] : rest);
      }
      persist(next);
    }
  });
  // Live feedback while dragging either end of the decoy range (saved on release via 'change').
  for (const id of ['decoy-min', 'decoy-max']) {
    $(id).addEventListener('input', (e) => {
      const keep = settings;
      settings = { ...settings, display: decoyDraft(e.target) };
      examples();
      preview(settings);
      settings = keep;
    });
  }

  for (const form of document.querySelectorAll('form.add')) {
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const input = form.querySelector('input');
      const name = input.value.trim();
      if (!name) return;
      const listName = form.dataset.list;
      const other = listName === 'alwaysChannels' ? 'neverChannels' : 'alwaysChannels';
      const lower = name.toLowerCase();
      const keep = (e) => e.name.toLowerCase() !== lower;
      let next = S.setPath(settings, `rules.${other}`, settings.rules[other].filter(keep));
      next = S.setPath(next, `rules.${listName}`, [...settings.rules[listName].filter(keep), { name }]);
      input.value = '';
      persist(next);
    });
  }

  $('rules-reset').addEventListener('click', () => {
    const def = SITES.defaultRules(site());
    const keep = { alwaysChannels: settings.rules.alwaysChannels, neverChannels: settings.rules.neverChannels };
    persist({ ...settings, rules: { ...def, ...keep } });
  });

  $('custom-reset').addEventListener('click', () => {
    const base = P.byId(settings.preset) || P.byId('blackout');
    persist(P.apply(settings, base.id));
  });

  $('reset').addEventListener('click', async () => {
    if (!confirm('Reset every Obfuscator setting, including your channel lists, keywords and wording?')) return;
    raw = await S.reset();
    render();
    renderJson(true);
  });

  wireJson();

  $('scope').addEventListener('change', (e) => {
    scope = e.target.value;
    showView('sites'); // keeps the choice on reload
    render();
  });
  for (const tab of document.querySelectorAll('[role="tab"][data-view]')) {
    tab.addEventListener('click', () => {
      if (tab.dataset.view === view) return;
      history.replaceState(null, '', location.pathname + location.search); // drop the old section
      showView(tab.dataset.view);
      window.scrollTo(0, 0);
    });
    // Arrow keys move between the two tabs.
    tab.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      const other = document.querySelector(`[role="tab"][data-view]:not([data-view="${tab.dataset.view}"])`);
      other.focus();
      other.click();
    });
  }
  // A link to a section on the other page opens that page first (then the browser scrolls).
  document.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a[href]');
    if (!a) return;
    if (a.hasAttribute('data-go-sites')) {
      e.preventDefault();
      openSite(scope);
      return;
    }
    const href = a.getAttribute('href');
    if (!href.startsWith('#')) return;
    const tab = document.getElementById(href.slice(1))?.closest('[data-tab]');
    if (tab && tab.dataset.tab !== view) showView(tab.dataset.tab);
  }, true);
  $('scope-reset').addEventListener('click', () => persistRaw(S.resetSite(raw, site())));

  S.onChange((next) => {
    raw = next;
    render();
  });
}

(async function init() {
  // A link straight to a section (…#s-wording) opens the page it is on.
  const target = location.hash && document.getElementById(decodeURIComponent(location.hash.slice(1)));
  const tab = target && target.closest('[data-tab]');
  showView(tab ? tab.dataset.tab : view);
  build();
  raw = await S.load();
  render();
  wire();
  // The page moves as it fills in, so go to the section again once it has.
  if (target && !target.hidden) target.scrollIntoView();
})();
