/**
 * A Playwright browser server in Playwright's Linux image, for the manual screenshots and the
 * visual check. Rendering (fonts, anti-aliasing) then depends only on that image, not on the
 * machine: a Mac and the CI runner produce the same pixels, so the committed screenshots in
 * docs/manual/images/ can be the visual check's baselines.
 *
 * The test runner stays on the host and connects over a WebSocket; `exposeNetwork: '<loopback>'`
 * (playwright.config.ts) sends the browser's requests to localhost back through the runner, so
 * the page reaches the stack on localhost:8080 on macOS and Linux alike.
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
/** The browser server's version must match the test runner's. */
export const PLAYWRIGHT_VERSION: string = (
  require('@playwright/test/package.json') as { version: string }
).version;
export const BROWSER_IMAGE = `mcr.microsoft.com/playwright:v${PLAYWRIGHT_VERSION}-noble`;
export const BROWSER_PORT = 3100;
export const BROWSER_WS = `ws://127.0.0.1:${BROWSER_PORT}/`;
const CONTAINER = 'ca-e2e-browser';
/** Maps system-ui and sans-serif to Liberation Sans, which has a bold weight (see the file). */
const FONTS_CONF = fileURLToPath(new URL('./fonts.conf', import.meta.url));
const START_TIMEOUT_MS = 180_000;

function docker(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    child.stderr.on('data', (d: Buffer) => (err += d.toString()));
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0
        ? resolve(out)
        : reject(new Error(`docker ${args.join(' ')} exited with ${code}: ${err.trim()}`)),
    );
  });
}

async function stop(): Promise<void> {
  await docker(['rm', '--force', CONTAINER]).catch(() => undefined);
}

/** Starts the browser server and resolves once it accepts connections; returns its teardown. */
export async function startBrowserServer(): Promise<() => Promise<void>> {
  await stop(); // a crashed earlier run can leave it behind
  await docker([
    'run',
    '--detach',
    '--rm',
    '--init',
    '--name',
    CONTAINER,
    '--publish',
    `127.0.0.1:${BROWSER_PORT}:${BROWSER_PORT}`,
    '--user',
    'pwuser',
    '--workdir',
    '/home/pwuser',
    '--volume',
    `${FONTS_CONF}:/etc/fonts/local.conf:ro`,
    BROWSER_IMAGE,
    'npx',
    '--yes',
    `playwright@${PLAYWRIGHT_VERSION}`,
    'run-server',
    '--port',
    String(BROWSER_PORT),
    '--host',
    '0.0.0.0',
  ]);
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    // The server answers plain HTTP on its port once it is listening.
    const up = await fetch(`http://127.0.0.1:${BROWSER_PORT}/`, {
      signal: AbortSignal.timeout(2000),
    }).then(
      () => true,
      () => false,
    );
    if (up) return stop;
    await new Promise((r) => setTimeout(r, 1000));
  }
  const logs = await docker(['logs', CONTAINER]).catch((e: Error) => e.message);
  await stop();
  throw new Error(
    `the browser server (${BROWSER_IMAGE}) did not start within ${START_TIMEOUT_MS / 1000} s\n${logs}`,
  );
}
