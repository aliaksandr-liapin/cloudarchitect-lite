/**
 * Browser end-to-end test. One project per provider setup, each with its own spec file and
 * Docker stack (see src/stack.ts); `E2E_SETUP=claude|gemini|all` picks one, unset runs all three
 * in turn. Uses the installed Chrome, so no browser download.
 *
 * `E2E_SETUP=manual` instead runs only tests/manual.spec.ts: the user manual's screenshots, taken
 * in a Linux browser in Docker (src/browser-server.ts) and compared with the committed ones in
 * docs/manual/images/. `pnpm manual` rewrites the ones that changed; `pnpm visual` only compares
 * (the CI visual check). Never part of a normal run.
 */
import { defineConfig } from '@playwright/test';
import { BROWSER_WS } from './src/browser-server.ts';

const SETUPS = ['claude', 'gemini', 'all'] as const;
const selected = process.env.E2E_SETUP;
const MANUAL = selected === 'manual';
if (selected && !MANUAL && !(SETUPS as readonly string[]).includes(selected)) {
  throw new Error(`E2E_SETUP must be one of ${SETUPS.join(', ')} or manual; got ${selected}`);
}

export default defineConfig({
  testDir: './tests',
  outputDir: './test-results',
  forbidOnly: !!process.env.CI,
  retries: 0,
  // Per test; a generation step alone may wait up to GENERATION_TIMEOUT_MS (tests/helpers.ts).
  timeout: 180_000,
  // The setups share port 8080, and each spec walks one journey in order.
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: 'http://localhost:8080',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    acceptDownloads: true,
  },
  ...(MANUAL && { globalSetup: './src/manual-global-setup.ts' }),
  // The manual screenshots are the baselines: tests/manual.spec.ts names each by its file.
  snapshotPathTemplate: '{testDir}/../../docs/manual/images/{arg}{ext}',
  expect: {
    toHaveScreenshot: {
      // Same image, same browser: no tolerance, so a one-pixel line still counts.
      maxDiffPixels: 0,
      animations: 'disabled',
      caret: 'hide',
      scale: 'css',
    },
  },
  projects: MANUAL
    ? [
        {
          name: 'manual',
          testMatch: 'manual.spec.ts',
          use: {
            connectOptions: { wsEndpoint: BROWSER_WS, exposeNetwork: '<loopback>' },
          },
        },
      ]
    : SETUPS.filter((s) => !selected || s === selected).map((s) => ({
        name: s,
        testMatch: `${s}.spec.ts`,
        // The installed Chrome, so no browser download.
        use: { channel: 'chrome' },
      })),
});
