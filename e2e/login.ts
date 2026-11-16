// `npm run e2e:login`: opens the test browser (same Chromium, profile and extension as `npm run e2e`)
// on X and YouTube so you can sign in by hand. Close the window when done; the sign-in stays in
// e2e/.profile.
//
// It starts Chromium directly, not through Playwright: X refuses logins from a browser under
// automation ("We've temporarily limited your login"). Here it's an ordinary browser window.

import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { DIST, PROFILE } from './harness';

if (!existsSync(path.join(DIST, 'manifest.json'))) throw new Error('dist/ is missing: run `npm run build` first');

const child = spawn(
  chromium.executablePath(),
  [
    `--user-data-dir=${PROFILE}`,
    `--disable-extensions-except=${DIST}`,
    `--load-extension=${DIST}`,
    '--no-first-run',
    '--no-default-browser-check',
    'https://x.com/login',
    'https://www.youtube.com/',
  ],
  { stdio: 'ignore' },
);
console.log('Sign in to X (and accept YouTube consent if asked), then quit the browser (Cmd+Q).');
child.on('exit', () => console.log('Saved to e2e/.profile.'));
