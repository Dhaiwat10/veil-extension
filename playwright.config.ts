import { defineConfig } from '@playwright/test';

// Live-site tests (e2e/): the built extension in a real Chromium against x.com and youtube.com.
// One worker, since every test shares the single persistent profile in e2e/.profile.
export default defineConfig({
  testDir: 'e2e',
  outputDir: 'e2e/results/artifacts',
  workers: 1,
  fullyParallel: false,
  timeout: 120_000,
  retries: 1,
  reporter: [['list'], ['html', { outputFolder: 'e2e/results/report', open: 'never' }]],
  use: { trace: 'retain-on-failure' },
});
