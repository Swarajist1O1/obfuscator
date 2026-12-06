/*
 * Minimal Chrome DevTools Protocol driver over --remote-debugging-pipe.
 * Branded Chrome ignores --load-extension, so extensions are loaded with
 * Extensions.loadUnpacked (needs --enable-unsafe-extension-debugging + a pipe).
 */
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

export async function launch({ headless = true, widevine = false } = {}) {
  const profile = mkdtempSync(join(tmpdir(), 'obf-chrome-'));
  // DRM for players that need it (Prime Video): a fresh profile has no Widevine until Chrome
  // downloads it, so borrow the one your own Chrome profile already downloaded, if any.
  if (widevine) {
    const own = join(homedir(), '.config/google-chrome/WidevineCdm');
    if (existsSync(own)) cpSync(own, join(profile, 'WidevineCdm'), { recursive: true });
  }
  const chrome = spawn(
    process.env.CHROME || 'google-chrome',
    [
      ...(headless ? ['--headless=new'] : []),
      '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
      // Muted: the live test plays real videos, and nobody wants to hear them.
      '--mute-audio',
      `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
      '--autoplay-policy=no-user-gesture-required', '--window-size=1400,1000', 'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] }
  );
  let stderr = '';
  chrome.stderr.on('data', (d) => (stderr += d));

  let nextId = 1;
  const pending = new Map();
  const errors = [];
  const listeners = new Map(); // CDP event name → [fn(params, sessionId)]
  let buf = '';
  chrome.stdio[4].on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\0')) >= 0) {
      const msg = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params.exceptionDetails;
        errors.push({ session: msg.sessionId, text: d.exception?.description || d.text, url: d.url || '' });
      }
      if (msg.method) for (const fn of listeners.get(msg.method) || []) fn(msg.params, msg.sessionId);
    }
  });

  function send(method, params = {}, sessionId) {
    const id = nextId++;
    chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
  }

  async function open(url) {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Runtime.enable', {}, sessionId);
    await send('Page.enable', {}, sessionId);
    await send('Page.navigate', { url }, sessionId);
    return sessionId;
  }

  async function evaluate(sessionId, expression) {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }

  async function waitFor(sessionId, expression, timeout = 6000) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      try {
        if (await evaluate(sessionId, expression)) return true;
      } catch (_) {}
      await new Promise((r) => setTimeout(r, 100));
    }
    return false;
  }

  async function screenshot(sessionId, { width = 1400, height = 1000, fullPage = false } = {}) {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
    if (fullPage) {
      const full = await evaluate(sessionId, 'document.documentElement.scrollHeight');
      await send('Emulation.setDeviceMetricsOverride', { width, height: full, deviceScaleFactor: 1, mobile: false }, sessionId);
    }
    const { data } = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
    return Buffer.from(data, 'base64');
  }

  async function loadExtension(path) {
    const { id } = await send('Extensions.loadUnpacked', { path });
    return id;
  }

  function close() {
    chrome.kill();
    setTimeout(() => rmSync(profile, { recursive: true, force: true }), 300);
  }

  /** Calls fn(params, sessionId) on every CDP event of this name (e.g. 'Fetch.requestPaused'). */
  function on(method, fn) {
    listeners.set(method, [...(listeners.get(method) || []), fn]);
  }

  return { send, open, evaluate, waitFor, screenshot, loadExtension, close, on, errors, stderr: () => stderr };
}
