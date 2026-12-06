/*
 * Builds obfuscator.zip for store upload: manifest + assets + src, without the
 * development-only auto-reloader (dev/reloader.js and the manifest's "background" entry).
 *
 *   npm run zip
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(ROOT, 'obfuscator.zip');
const work = mkdtempSync(join(tmpdir(), 'obf-zip-'));
try {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'manifest.json'), 'utf8'));
  delete manifest.background;
  writeFileSync(join(work, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  cpSync(join(ROOT, 'assets'), join(work, 'assets'), { recursive: true });
  cpSync(join(ROOT, 'src'), join(work, 'src'), { recursive: true });
  rmSync(out, { force: true });
  execFileSync('zip', ['-qr', out, 'manifest.json', 'assets', 'src'], { cwd: work, stdio: 'inherit' });
  console.log(`wrote ${out}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
