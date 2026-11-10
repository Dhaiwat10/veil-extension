// Bundles the extension into dist/. `node build.mjs` builds once; `--watch` rebuilds on change.
//
//   NSA_SERVER_URL   our classification server (default: the live server, https://veil.dhaiwat.com;
//                    use http://localhost:8787 for `wrangler dev`);
//                    its origin is added to dist/manifest.json host_permissions
//   NSA_UPGRADE_URL  the GTA 6 Pass page on the website (default https://veil.dhaiwat.com/#pass)
//   NSA_PASS_URL     the GTA 6 Pass checkout (default the Gumroad product, https://dhaiwat10.gumroad.com/l/stvyc)

import * as esbuild from 'esbuild';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { watch as watchFs } from 'node:fs';
import path from 'node:path';

const watch = process.argv.includes('--watch');
const outdir = 'dist';

/** An http(s) URL from the environment, without a trailing slash. */
function urlFromEnv(name, fallback) {
  const raw = process.env[name]?.trim() || fallback;
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${name} is not a URL: ${raw}`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error(`${name} must be http(s): ${raw}`);
  return url.toString().replace(/\/$/, '');
}

const serverUrl = urlFromEnv('NSA_SERVER_URL', 'https://veil.dhaiwat.com');
const upgradeUrl = urlFromEnv('NSA_UPGRADE_URL', 'https://veil.dhaiwat.com/#pass');
const passUrl = urlFromEnv('NSA_PASS_URL', 'https://dhaiwat10.gumroad.com/l/stvyc');
const serverPermission = `${new URL(serverUrl).origin}/*`;

/** Static files copied verbatim: [source, destination inside dist]. */
const STATIC = [
  ['manifest.json', 'manifest.json'],
  ['popup.html', 'popup.html'],
  ['options.html', 'options.html'],
  ['welcome.html', 'welcome.html'],
  ['src/core/eye.css', 'eye.css'],
  ['src/sites/x.css', 'x.css'],
  ['src/sites/youtube.css', 'youtube.css'],
  ['src/ui.css', 'ui.css'],
  ['icons', 'icons'],
];

async function copyStatic() {
  await Promise.all(STATIC.map(([from, to]) => cp(from, path.join(outdir, to), { recursive: true })));
  await writeManifest();
}

/** dist/manifest.json gets the server's origin in host_permissions. */
async function writeManifest() {
  const file = path.join(outdir, 'manifest.json');
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  const hosts = new Set(manifest.host_permissions ?? []);
  hosts.add(serverPermission);
  manifest.host_permissions = [...hosts];
  await writeFile(file, `${JSON.stringify(manifest, null, 2)}\n`);
}

/** @type {import('esbuild').BuildOptions} */
const options = {
  entryPoints: {
    background: 'src/background.ts',
    x: 'src/sites/x.ts',
    youtube: 'src/sites/youtube.ts',
    popup: 'src/popup.ts',
    options: 'src/options.ts',
    welcome: 'src/welcome.ts',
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
  define: {
    NSA_SERVER_URL: JSON.stringify(serverUrl),
    NSA_UPGRADE_URL: JSON.stringify(upgradeUrl),
    NSA_PASS_URL: JSON.stringify(passUrl),
  },
};

console.log(`server ${serverUrl} · upgrade ${upgradeUrl} · pass ${passUrl}`);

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
