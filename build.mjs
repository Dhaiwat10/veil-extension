// Bundles the extension into dist/. `node build.mjs` builds once; `--watch` rebuilds on change.

import * as esbuild from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';
import { watch as watchFs } from 'node:fs';
import path from 'node:path';

const watch = process.argv.includes('--watch');
const outdir = 'dist';

/** Static files copied verbatim: [source, destination inside dist]. */
const STATIC = [
  ['manifest.json', 'manifest.json'],
  ['popup.html', 'popup.html'],
  ['options.html', 'options.html'],
  ['src/core/eye.css', 'eye.css'],
  ['src/sites/x.css', 'x.css'],
  ['src/sites/youtube.css', 'youtube.css'],
  ['src/ui.css', 'ui.css'],
  ['icons', 'icons'],
];

async function copyStatic() {
  await Promise.all(STATIC.map(([from, to]) => cp(from, path.join(outdir, to), { recursive: true })));
}

/** @type {import('esbuild').BuildOptions} */
const options = {
  entryPoints: {
    background: 'src/background.ts',
    x: 'src/sites/x.ts',
    youtube: 'src/sites/youtube.ts',
    popup: 'src/popup.ts',
    options: 'src/options.ts',
  },
  outdir,
  bundle: true,
  format: 'iife',
  target: 'chrome120',
  platform: 'browser',
  sourcemap: watch ? 'inline' : false,
  minify: false,
  legalComments: 'none',
  logLevel: 'info',
};

await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });
await copyStatic();

if (watch) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
  for (const [from] of STATIC) {
    watchFs(from, { recursive: true }, () => {
      copyStatic().then(
        () => console.log(`[static] copied after change in ${from}`),
        (err) => console.error('[static] copy failed:', err),
      );
    });
  }
  console.log('watching for changes…');
} else {
  await esbuild.build(options);
}
