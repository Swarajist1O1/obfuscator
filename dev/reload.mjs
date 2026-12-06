/*
 * Tells the browser to reload the unpacked extension (see dev/reloader.js):
 *
 *   npm run reload
 *
 * Refuses if the manifest points at a file that doesn't exist, because Chrome would
 * then fail to load the extension at all and the auto-reload would stop working.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(join(ROOT, 'manifest.json'), 'utf8'));

const files = [
  ...(manifest.content_scripts || []).flatMap((cs) => [...(cs.js || []), ...(cs.css || [])]),
  manifest.background && manifest.background.service_worker,
  ...((manifest.background && manifest.background.scripts) || []),
  manifest.action && manifest.action.default_popup,
  manifest.options_ui && manifest.options_ui.page,
  manifest.options_page,
  ...Object.values(manifest.icons || {}),
].filter(Boolean);

const missing = [...new Set(files)].filter((f) => !existsSync(join(ROOT, f)));
if (missing.length) {
  console.error(`Not reloading: manifest.json refers to missing files:\n  ${missing.join('\n  ')}`);
  process.exit(1);
}

const stamp = new Date().toISOString();
writeFileSync(join(ROOT, 'dev/reload-stamp.txt'), stamp + '\n');
console.log(`reload requested (${stamp})`);
