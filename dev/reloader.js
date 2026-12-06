/*
 * Development only: reloads the extension when dev/reload-stamp.txt changes, so code
 * changes show up without visiting chrome://extensions.
 *
 *   npm run reload     checks the code, then bumps the stamp → the browser reloads
 *                      the extension and refreshes open tabs on supported sites
 *                      (muted, with any video held paused, so nothing starts playing)
 *
 * It does nothing unless the extension was loaded unpacked, and `npm run zip` leaves it
 * (and the manifest's "background" entry) out of the package.
 */
const STAMP_URL = chrome.runtime.getURL('dev/reload-stamp.txt');
const KEY = 'obfuscator.dev.loadedStamp'; // session storage: cleared whenever the extension reloads
const POLL_MS = 1000;

const isDev = chrome.management.getSelf().then(
  (info) => info.installType === 'development',
  () => false
);

async function readStamp() {
  try {
    const res = await fetch(`${STAMP_URL}?t=${Date.now()}`, { cache: 'no-store' });
    return res.ok ? (await res.text()).trim() : '';
  } catch (_) {
    return ''; // no stamp yet (fresh checkout)
  }
}

/** A reload with a broken manifest would unload the extension for good, so look first. */
async function safeToReload() {
  try {
    const manifest = await (await fetch(chrome.runtime.getURL('manifest.json') + `?t=${Date.now()}`, { cache: 'no-store' })).json();
    const files = (manifest.content_scripts || []).flatMap((cs) => [...(cs.js || []), ...(cs.css || [])]);
    const found = await Promise.all(files.map((f) => fetch(chrome.runtime.getURL(f), { cache: 'no-store' }).then((r) => r.ok, () => false)));
    return found.every(Boolean);
  } catch (_) {
    return false;
  }
}

let busy = false;
async function tick() {
  if (busy) return;
  busy = true;
  try {
    const stamp = await readStamp();
    // The storage call also counts as extension activity, which keeps this worker awake.
    const { [KEY]: loaded } = await chrome.storage.session.get(KEY);
    if (loaded === undefined) await chrome.storage.session.set({ [KEY]: stamp });
    else if (stamp && stamp !== loaded && (await safeToReload())) chrome.runtime.reload();
  } finally {
    busy = false;
  }
}

let started = false;
async function start() {
  if (started) return;
  started = true;
  if (!(await isDev)) return;
  setInterval(tick, POLL_MS);
  tick();
}

// Tabs this worker refreshed. A refreshed video page starts playing by itself, out loud, so
// each one is muted for the reload, and its content script (core.js#devQuiet) asks here,
// holds the video paused for a few seconds, then asks to be unmuted.
const quiet = new Set();
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  const tab = sender.tab && sender.tab.id;
  if (!msg || tab == null) return;
  if (msg.type === 'obf:dev-quiet') reply({ quiet: quiet.has(tab) });
  else if (msg.type === 'obf:dev-unmute' && quiet.delete(tab)) chrome.tabs.update(tab, { muted: false }).catch(() => {});
});

/** Content scripts in open tabs belong to the old version; reload those tabs. */
async function refreshTabs() {
  const patterns = chrome.runtime.getManifest().host_permissions || [];
  const tabs = await chrome.tabs.query({ url: patterns });
  for (const tab of tabs) {
    // Don't interrupt something that is playing; that tab picks the update up on its next load.
    if (tab.audible || tab.discarded) continue;
    // Still navigating: the page that arrives gets the new scripts anyway, and reloading
    // now would cancel the navigation and reload the previous page instead.
    if (tab.pendingUrl) continue;
    // A tab the user muted stays muted and isn't ours to unmute later.
    if (!(tab.mutedInfo && tab.mutedInfo.muted)) {
      quiet.add(tab.id);
      await chrome.tabs.update(tab.id, { muted: true }).catch(() => {});
    }
    chrome.tabs.reload(tab.id);
  }
}

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  if ((reason === 'install' || reason === 'update') && (await isDev)) refreshTabs();
  start();
});
chrome.runtime.onStartup.addListener(start);
// Any browsing wakes the worker back up if the browser put it to sleep.
chrome.tabs.onUpdated.addListener(start);
chrome.tabs.onActivated.addListener(start);
start();
