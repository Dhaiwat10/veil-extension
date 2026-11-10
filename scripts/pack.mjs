// Packs the built extension (dist/) into store/veil-<version>.zip, the file uploaded to the Chrome
// Web Store. Run through `npm run pack`, which builds first. manifest.json sits at the zip root.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const out_dir = path.join(root, 'store');
const { version } = JSON.parse(readFileSync(path.join(root, 'manifest.json'), 'utf8'));

if (!existsSync(path.join(dist, 'manifest.json'))) {
  console.error('dist/manifest.json missing: run `npm run build` first.');
  process.exit(1);
}

// One zip at a time: drop older versions.
for (const f of readdirSync(out_dir)) if (/^veil-.*\.zip$/.test(f)) rmSync(path.join(out_dir, f));

const out = path.join(out_dir, `veil-${version}.zip`);
// -X: no extra file attributes; run inside dist/ so its contents sit at the zip root.
execFileSync('zip', ['-r', '-X', '-q', out, '.', '-x', '.*', '*/.*'], { cwd: dist, stdio: 'inherit' });
console.log(`store/veil-${version}.zip  ${(statSync(out).size / 1024).toFixed(0)} KB`);
