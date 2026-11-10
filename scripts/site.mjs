// Packs the built extension (dist/) into server/site/veil-<version>.zip for the landing page's
// download (GET /download redirects to it). Run through `npm run site`, which builds first.
// The zip has manifest.json at its root, so "Load unpacked" works on the unzipped folder.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const site = path.join(root, 'server', 'site');
const { version } = JSON.parse(readFileSync(path.join(root, 'manifest.json'), 'utf8'));

if (!existsSync(path.join(dist, 'manifest.json'))) {
  console.error('dist/manifest.json missing: run `npm run build` first.');
  process.exit(1);
}

// One zip at a time: drop older versions.
for (const f of readdirSync(site)) if (/^veil-.*\.zip$/.test(f)) rmSync(path.join(site, f));

const out = path.join(site, `veil-${version}.zip`);
// -X: no extra file attributes; run inside dist/ so its contents sit at the zip root.
execFileSync('zip', ['-r', '-X', '-q', out, '.', '-x', '.*', '*/.*'], { cwd: dist, stdio: 'inherit' });
console.log(`server/site/veil-${version}.zip  ${(statSync(out).size / 1024).toFixed(0)} KB`);
