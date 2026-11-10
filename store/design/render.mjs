// Renders the store images in store/design/*.html to store/screenshots/ with headless Chrome.
//
//   node store/design/render.mjs            # everything
//   node store/design/render.mjs popup      # only re-capture the popup (needs the fixture served)
//   node store/design/render.mjs 1 3 promo  # a subset of pages
//   node store/design/render.mjs site       # the website's frame-only crops -> server/site/img/*.webp
//
// puppeteer-core is loaded from PUPPETEER_DIR (a node_modules folder) or the project's node_modules.
// The popup capture loads fixtures/popup.html?shot from POPUP_ORIGIN (default http://localhost:5178,
// e.g. `python3 -m http.server 5178` at the repo root) after `npm run build`.

import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(here, '../screenshots');
const assets = path.join(here, 'assets');
const siteImg = path.resolve(here, '../../server/site/img');

// Website images: frame-only crops of the raw captures (no store headline, no window chrome; the page
// frames them in CSS so the frame follows its light/dark theme). Raw px; captures are retina, so a
// crop of W raw px is shown at W/2 CSS px and is already 2x. `scale` resizes before encoding.
const siteCrops = [
  // Twitter "GTA 6", Top: the middle column under the tabs, stopping above Chrome's link-preview
  // tooltip; it ends on the second post's blurred text, just above its image (raw y≈1600).
  { file: 'twitter.webp', src: '../raw/x-gta6.png', x: 569, y: 376, w: 1194, h: 1212, scale: 1 },
  // YouTube "GTA 6": results column below the chips, before the unblurred "Grand Theft Auto VI"
  // panel (raw x≈1740) and above the Shorts shelf.
  { file: 'youtube.webp', src: '../raw/yt-gta6.png', x: 160, y: 372, w: 1566, h: 1328, scale: 1 },
  // The real popup, captured at 4x (320 CSS px wide); 2x is plenty for the page.
  { file: 'popup.webp', src: 'assets/popup@4x.png', x: 0, y: 0, w: 1280, h: 1332, scale: 0.5 },
];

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
// `site` writes into the server's folder, so it runs only when asked for by name.
const want = (k) => (wanted.length === 0 && k !== 'site') || wanted.includes(k);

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

  if (want('site')) {
    await mkdir(siteImg, { recursive: true });
    const page = await browser.newPage();
    for (const c of siteCrops) {
      // A data: URL keeps the canvas untainted (file:// images can't be exported).
      const url = 'data:image/png;base64,' + (await readFile(path.join(here, c.src))).toString('base64');
      const b64 = await page.evaluate(async (c, url) => {
        const img = new Image();
        img.src = url;
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(c.w * c.scale);
        canvas.height = Math.round(c.h * c.scale);
        const g = canvas.getContext('2d');
        g.imageSmoothingQuality = 'high';
        g.drawImage(img, c.x, c.y, c.w, c.h, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/webp', 0.88).split(',')[1];
      }, c, url);
      const buf = Buffer.from(b64, 'base64');
      await writeFile(path.join(siteImg, c.file), buf);
      console.log(`site/img/${c.file}  ${Math.round(c.w * c.scale)}×${Math.round(c.h * c.scale)}  ${(buf.length / 1024).toFixed(0)} KB`);
    }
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
