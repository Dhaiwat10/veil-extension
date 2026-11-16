// Shared setup for the live-site tests: a real Chromium with dist/ loaded as an unpacked extension,
// on a persistent profile (e2e/.profile, git-ignored) that keeps the X / YouTube sign-in from
// `npm run e2e:login`. Settings are written straight into chrome.storage.local through the
// extension's service worker, exactly what the popup does.

import { chromium, test as base, expect, type BrowserContext, type Page, type Worker } from '@playwright/test';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Settings, Site } from '../src/types';

const here = path.dirname(fileURLToPath(import.meta.url));
export const DIST = path.resolve(here, '../dist');
export const PROFILE = path.resolve(here, '.profile');

/** Launches Chromium with the built extension. Headed only when HEADED=1 (or for login). */
export async function launch(opts: { headed?: boolean } = {}): Promise<BrowserContext> {
  if (!existsSync(path.join(DIST, 'manifest.json'))) throw new Error('dist/ is missing: run `npm run build` first');
  const headed = opts.headed ?? process.env.HEADED === '1';
  return chromium.launchPersistentContext(PROFILE, {
    // The full Chromium build (not headless-shell) is the one that runs extensions, headless too.
    channel: 'chromium',
    headless: !headed,
    viewport: { width: 1280, height: 900 },
    args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
    // Use the real macOS keychain, like the plain browser `npm run e2e:login` opens; with Playwright's
    // default mock keychain, the cookies saved there (the X sign-in) can't be decrypted.
    ignoreDefaultArgs: ['--use-mock-keychain'],
  });
}

export async function serviceWorker(context: BrowserContext): Promise<Worker> {
  return context.serviceWorkers().find((w) => w.url().endsWith('/background.js')) ?? (await context.waitForEvent('serviceworker'));
}

export const DEFAULT_TEST_SETTINGS: Settings = {
  enabled: true,
  sensitivity: 'balanced',
  scanImages: true,
  mutes: [{ id: 'spoilers:gta 6', label: 'GTA 6 spoilers', enabled: true } as Settings['mutes'][number]],
  sites: { x: true, youtube: true },
};

/** Writes settings the way the popup does (read-modify-write of `settings`). */
export async function setSettings(worker: Worker, patch: Partial<Settings>): Promise<void> {
  await worker.evaluate(async (p) => {
    const { settings } = (await chrome.storage.local.get('settings')) as { settings?: object };
    await chrome.storage.local.set({ settings: { ...(settings ?? {}), ...p }, welcomedAt: Date.now() });
  }, patch);
}

export async function setSite(worker: Worker, site: Site, on: boolean): Promise<void> {
  await worker.evaluate(async ([s, v]) => {
    const { settings } = (await chrome.storage.local.get('settings')) as { settings: Settings };
    await chrome.storage.local.set({ settings: { ...settings, sites: { ...settings.sites, [s]: v } } });
  }, [site, on] as const);
}

/**
 * Wraps the worker's global fetch once: counts classification calls (our server's /v1/classify, or
 * Jev with an own key) and can delay them, to stand in for a slow network. Re-installed on every
 * call, since the worker can restart.
 */
async function classifyHook(worker: Worker, delayMs?: number): Promise<number> {
  return worker.evaluate((delay) => {
    const g = self as unknown as { fetch: typeof fetch; __veilCalls?: number; __veilWrapped?: boolean; __veilDelay?: number };
    if (!g.__veilWrapped) {
      const real = g.fetch.bind(self);
      g.__veilCalls = 0;
      g.fetch = async (input, init) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.includes('/v1/classify') || url.includes('typesafe.ai')) {
          g.__veilCalls = (g.__veilCalls ?? 0) + 1;
          if (g.__veilDelay) await new Promise((r) => setTimeout(r, g.__veilDelay));
        }
        return real(input, init);
      };
      g.__veilWrapped = true;
    }
    if (delay !== undefined) g.__veilDelay = delay;
    return g.__veilCalls ?? 0;
  }, delayMs);
}

export const countClassifyCalls = (worker: Worker) => classifyHook(worker);

/** Delays every classification request by `ms` (0 to stop). */
export const slowClassify = (worker: Worker, ms: number) => classifyHook(worker, ms).then(() => undefined);

export interface FeedState {
  off: boolean;
  hosts: number;
  pending: number;
  states: Record<string, number>;
  /** Hosts with at least one element whose computed filter is a blur. */
  blurred: number;
  /** On-screen hosts that are blurred, and how many of those have the reveal eye. */
  onScreenBlurred: number;
  onScreenBlurredWithEye: number;
}

/** What Veil did to the page, read from its own attributes and the computed styles. */
export async function feedState(page: Page): Promise<FeedState> {
  return page.evaluate(() => {
    const hosts = [...document.querySelectorAll<HTMLElement>('[data-nsa-id]')];
    const states: Record<string, number> = {};
    let blurred = 0;
    let onScreenBlurred = 0;
    let onScreenBlurredWithEye = 0;
    for (const h of hosts) {
      const s = h.getAttribute('data-nsa') ?? 'none';
      states[s] = (states[s] ?? 0) + 1;
      const els = [h, ...h.querySelectorAll<HTMLElement>('*')];
      if (!els.some((el) => getComputedStyle(el).filter.includes('blur'))) continue;
      blurred++;
      const r = h.getBoundingClientRect();
      if (r.bottom > 0 && r.top < innerHeight) {
        onScreenBlurred++;
        if (h.querySelector(':scope > button.nsa-eye')) onScreenBlurredWithEye++;
      }
    }
    return { off: document.documentElement.hasAttribute('data-nsa-off'), hosts: hosts.length, pending: states.pending ?? 0, states, blurred, onScreenBlurred, onScreenBlurredWithEye };
  });
}

/** Scrolls a few screens so more posts mount and get classified. */
export async function scroll(page: Page, screens = 3): Promise<void> {
  for (let i = 0; i < screens; i++) {
    await page.mouse.wheel(0, 900);
    await page.waitForTimeout(700);
  }
}

/** Waits until Veil has classified at least `min` posts (any state but pending). */
export async function waitForVerdicts(page: Page, min = 3, timeout = 45_000): Promise<FeedState> {
  let last: FeedState | undefined;
  await expect
    .poll(
      async () => {
        last = await feedState(page);
        return last.hosts - last.pending;
      },
      { timeout, intervals: [1000] },
    )
    .toBeGreaterThanOrEqual(min);
  return last!;
}

type Fixtures = { context: BrowserContext; worker: Worker; page: Page };

/** One browser for the whole file (the profile can only be open once), fresh default settings per test. */
export const test = base.extend<Fixtures, { shared: BrowserContext }>({
  shared: [
    async ({}, use) => {
      const context = await launch();
      await use(context);
      await context.close();
    },
    { scope: 'worker' },
  ],
  context: async ({ shared }, use) => use(shared),
  worker: async ({ shared }, use) => {
    const worker = await serviceWorker(shared);
    await setSettings(worker, DEFAULT_TEST_SETTINGS);
    await use(worker);
  },
  page: async ({ shared, worker: _ }, use) => {
    // Close leftovers, e.g. the welcome tab a fresh profile opens once.
    for (const p of shared.pages()) await p.close();
    const page = await shared.newPage();
    await use(page);
    await page.close();
  },
});

export { expect };

/** Saves a screenshot to e2e/results/<name>.png and attaches it to the report. */
export async function shot(page: Page, name: string): Promise<void> {
  const file = path.resolve(here, 'results', `${name}.png`);
  await page.screenshot({ path: file });
  await test.info().attach(name, { path: file, contentType: 'image/png' });
}
