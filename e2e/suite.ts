// The same checks for each site, against the live page.

import type { Page } from '@playwright/test';
import type { Site } from '../src/types';
import { countClassifyCalls, DEFAULT_TEST_SETTINGS, expect, feedState, scroll, setSettings, setSite, shot, slowClassify, test, waitForVerdicts } from './harness';

export interface SiteSpec {
  site: Site;
  other: Site;
  /** A live page that reliably has GTA 6 spoiler-ish posts. */
  url: string;
  /** Resolves when posts are on the page; skips the test with a hint when they never show (e.g. signed out). */
  ready(page: Page): Promise<void>;
}

export function defineSiteTests(spec: SiteSpec): void {
  const { site, other } = spec;

  test.describe(`${site} (live)`, () => {
    test.describe.configure({ mode: 'serial' });

    test('classifies posts and blurs spoilers', async ({ page }) => {
      await page.goto(spec.url);
      await spec.ready(page);
      await scroll(page, 2);
      const state = await waitForVerdicts(page, 5);
      await shot(page, `${site}-on`);
      test.info().annotations.push({ type: 'verdicts', description: JSON.stringify(state.states) });
      expect(state.off).toBe(false);
      // The search pages are full of GTA 6 spoilers and leaks; at least one should be hidden.
      await expect.poll(async () => (await feedState(page)).blurred, { timeout: 30_000 }).toBeGreaterThan(0);
    });

    test(`turning ${site} off clears the page and stops classifying`, async ({ page, worker }) => {
      await page.goto(spec.url);
      await spec.ready(page);
      await waitForVerdicts(page, 3);

      await setSite(worker, site, false);
      await expect.poll(async () => (await feedState(page)).off, { timeout: 5_000 }).toBe(true);
      const before = await countClassifyCalls(worker);
      await scroll(page, 4);
      const off = await feedState(page);
      await shot(page, `${site}-off`);
      expect(off.blurred, 'nothing is blurred while the site is off').toBe(0);
      expect(await countClassifyCalls(worker), 'no posts are sent while the site is off').toBe(before);

      // Survives a reload: the page starts off.
      await page.reload();
      await spec.ready(page);
      await scroll(page, 2);
      const reloaded = await feedState(page);
      expect(reloaded.off).toBe(true);
      expect(reloaded.blurred).toBe(0);

      // Back on without a reload: classification resumes and blur comes back.
      await setSite(worker, site, true);
      await expect.poll(async () => (await feedState(page)).off, { timeout: 5_000 }).toBe(false);
      await scroll(page, 2);
      await waitForVerdicts(page, 3);
      await shot(page, `${site}-back-on`);
    });

    test(`turning ${other} off leaves ${site} on`, async ({ page, worker }) => {
      await setSite(worker, other, false);
      await page.goto(spec.url);
      await spec.ready(page);
      await scroll(page, 2);
      const state = await waitForVerdicts(page, 3);
      expect(state.off).toBe(false);
    });

    test('a slow check still gets an eye', async ({ page, worker }) => {
      // A topic this session has never scored, so nothing comes from the score cache.
      await setSettings(worker, { mutes: [...DEFAULT_TEST_SETTINGS.mutes, { id: '', label: `e2e slow ${Date.now()}`, enabled: true } as never] });
      await slowClassify(worker, 40_000);
      try {
        await page.goto(spec.url);
        await spec.ready(page);
        // Pending at first (light blur, no eye); within ~10 s every blurred post on screen has the eye.
        await expect
          .poll(async () => {
            const s = await feedState(page);
            return s.onScreenBlurred > 0 && s.onScreenBlurredWithEye === s.onScreenBlurred;
          }, { timeout: 20_000, intervals: [1000] })
          .toBe(true);
        await shot(page, `${site}-slow-eye`);
      } finally {
        await slowClassify(worker, 0);
      }
    });

    test('pause still turns everything off', async ({ page, worker }) => {
      await page.goto(spec.url);
      await spec.ready(page);
      await waitForVerdicts(page, 3);
      await setSettings(worker, { enabled: false });
      await expect.poll(async () => (await feedState(page)).off, { timeout: 5_000 }).toBe(true);
      // Blur fades out (a CSS transition), so give it a moment.
      await expect.poll(async () => (await feedState(page)).blurred, { timeout: 5_000 }).toBe(0);
      await shot(page, `${site}-paused`);
    });
  });
}
