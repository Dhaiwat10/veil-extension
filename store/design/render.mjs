// Renders the store images in store/design/*.html to store/screenshots/ with headless Chrome.
//
//   node store/design/render.mjs            # everything
//   node store/design/render.mjs popup      # only re-capture the popup (needs the fixture served)
//   node store/design/render.mjs 1 3 promo  # a subset of pages
//
// puppeteer-core is loaded from PUPPETEER_DIR (a node_modules folder) or the project's node_modules.
// The popup capture loads fixtures/popup.html?shot from POPUP_ORIGIN (default http://localhost:5178,
// e.g. `python3 -m http.server 5178` at the repo root) after `npm run build`.

import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(here, '../screenshots');
const assets = path.join(here, 'assets');

const modulesDir =
  process.env.PUPPETEER_DIR ||
  [path.resolve(here, '../../node_modules'), '/private/tmp/claude-501/-Users-Apple-code-no-spoilers-ahead/140a1a86-ec84-4cec-9f4f-f984e5cbbe30/scratchpad/node_modules'].find((d) =>
    existsSync(path.join(d, 'puppeteer-core')),
  );
const require = createRequire(path.join(modulesDir, 'x.js'));
const puppeteer = require('puppeteer-core');

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const POPUP_ORIGIN = process.env.POPUP_ORIGIN || 'http://localhost:5178';

const pages = [
  { key: '1', html: '1-twitter.html', file: '1-twitter-spoilers.png', w: 1280, h: 800 },
  { key: '2', html: '2-youtube.html', file: '2-youtube.png', w: 1280, h: 800 },
  { key: '3', html: '3-popup.html', file: '3-mute-in-plain-words.png', w: 1280, h: 800 },
  { key: '4', html: '4-privacy.html', file: '4-privacy.png', w: 1280, h: 800 },
  { key: 'promo', html: 'promo-440x280.html', file: 'promo-440x280.png', w: 440, h: 280 },
  { key: 'marquee', html: 'marquee-1400x560.html', file: 'marquee-1400x560.png', w: 1400, h: 560 },
];

const wanted = process.argv.slice(2);
const want = (k) => wanted.length === 0 || wanted.includes(k);

const settle = (page) =>
  page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(
      [...document.images].map((img) =>
        img.complete ? null : new Promise((r) => (img.onload = img.onerror = r)),
      ),
    );
  });

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--hide-scrollbars'] });
try {
  if (want('popup')) {
    await mkdir(assets, { recursive: true });
    const page = await browser.newPage();
    await page.setViewport({ width: 800, height: 900, deviceScaleFactor: 4 });
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
    await page.goto(`${POPUP_ORIGIN}/fixtures/popup.html?shot`, { waitUntil: 'networkidle0' });
    // The fixture's state lives in a top-level `store` const; give it the listing's example topics.
    await page.evaluate(() => {
      store.settings.mutes = [
        { id: 'spoilers:gta 6', label: 'GTA 6 spoilers', enabled: true },
        { id: 'spoilers:severance', label: 'Severance spoilers', enabled: true },
        { id: 'topic:ai', label: 'AI', enabled: true },
        { id: 'topic:crypto', label: 'crypto', enabled: false },
      ];
      store.stats.hidden = 37;
      document.body.style.background = '#08090a';
      const f = document.getElementById('popup');
      f.style.borderRadius = '0';
      f.style.boxShadow = 'none';
      document.getElementById('quota').click(); // off: not at the daily limit (this also reloads the popup)
    });
    await new Promise((r) => setTimeout(r, 600));
    const frame = page.frames().find((f) => f !== page.mainFrame());
    await frame.evaluate(() => document.fonts.ready);
    const h = await frame.evaluate(() => {
      const b = document.body.getBoundingClientRect();
      return Math.ceil(b.bottom + parseFloat(getComputedStyle(document.body).marginBottom));
    });
    await page.evaluate((h) => (document.getElementById('popup').style.height = `${h}px`), h);
    await new Promise((r) => setTimeout(r, 200));
    const el = await page.$('#popup');
    await el.screenshot({ path: path.join(assets, 'popup@4x.png'), omitBackground: false });
    console.log(`popup@4x.png  (popup is 320×${h} CSS px)`);
    await page.close();
  }

  for (const p of pages) {
    if (!want(p.key)) continue;
    const page = await browser.newPage();
    await page.setViewport({ width: p.w, height: p.h, deviceScaleFactor: 1 });
    await page.goto('file://' + path.join(here, p.html), { waitUntil: 'load' });
    await settle(page);
    await page.screenshot({ path: path.join(out, p.file), clip: { x: 0, y: 0, width: p.w, height: p.h }, omitBackground: false });
    console.log(`${p.file}  ${p.w}×${p.h}`);
    await page.close();
  }
} finally {
  await browser.close();
}
