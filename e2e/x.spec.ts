import { test } from './harness';
import { defineSiteTests } from './suite';

defineSiteTests({
  site: 'x',
  other: 'youtube',
  url: 'https://x.com/search?q=gta%206%20spoilers&src=typed_query',
  async ready(page) {
    try {
      await page.locator('article[data-testid="tweet"]').first().waitFor({ timeout: 30_000 });
    } catch {
      // Search needs an account; X sends signed-out visitors to /login or /i/flow.
      test.skip(true, `no tweets at ${page.url()}: sign in to X with \`npm run e2e:login\``);
    }
  },
});
