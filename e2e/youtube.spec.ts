import { test } from './harness';
import { defineSiteTests } from './suite';

defineSiteTests({
  site: 'youtube',
  other: 'x',
  url: 'https://www.youtube.com/results?search_query=gta+6+story+ending+spoilers',
  async ready(page) {
    // Signed out in the EU, YouTube shows a consent page first; that needs a human (npm run e2e:login).
    if (page.url().includes('consent.')) test.skip(true, 'YouTube consent page: run `npm run e2e:login` and accept it once');
    await page.locator('ytd-video-renderer').first().waitFor({ timeout: 30_000 });
  },
});
