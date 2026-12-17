/**
 * Screenshots for the user manual (docs/manual/), and the visual check. It walks the product the
 * way the manual describes it and compares one screenshot per screen with docs/manual/images/
 * (the baselines; see snapshotPathTemplate in playwright.config.ts). The browser runs in
 * Playwright's Linux image, so the pixels don't depend on the machine.
 *
 * - `pnpm --filter @cloudarchitect/e2e manual` rewrites the screenshots that changed.
 * - `pnpm visual` only compares: every differing screen fails, with expected, actual and diff
 *   images in e2e/test-results/.
 *
 * Both need Docker (the stack + fake AI, like the e2e test, and the browser) and port 8080 free.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { awsCatalog } from '@cloudarchitect/catalog';
import type { Project } from '@cloudarchitect/domain';
import { REVIEW_FIXTURES } from '../fake-ai/fixtures.ts';
import { FAKE_KEYS, startStack, type Stack } from '../src/stack.ts';
import { PROMPTS } from '../src/prompts.ts';
import {
  canvas,
  clickEdge,
  closeWindows,
  enqueue,
  enterKey,
  expectedDesigns,
  expectNodes,
  GENERATION_TIMEOUT_MS,
  openWindow,
} from './helpers.ts';

const VIEWPORT = { width: 1440, height: 900 };
const FIXED_TIME = '2026-12-01T10:00:00.000Z';

let stack: Stack;
let page: Page;
let design: Project;

/** Fits the diagram to the canvas as it is now (the column may have changed width since load). */
async function fit(): Promise<void> {
  await page.getByRole('button', { name: 'Fit View' }).click();
  await page.waitForTimeout(500);
}
/**
 * No focus ring in a screenshot: drop the keyboard focus (a field being typed in keeps it) and
 * move the pointer off the controls.
 */
async function unfocus(): Promise<void> {
  // A string, so the e2e tsconfig needs no DOM types.
  await page.evaluate(
    "document.activeElement instanceof HTMLButtonElement || document.activeElement instanceof HTMLAnchorElement || document.activeElement?.tagName === 'SUMMARY' ? document.activeElement.blur() : undefined",
  );
  await page.mouse.move(VIEWPORT.width - 1, VIEWPORT.height - 1);
}
/*
 * Soft, so one run reports every screen that changed instead of stopping at the first. The
 * remaining steps still run: the walk doesn't depend on how a screen looked.
 */
/** The whole window. */
async function shot(name: string): Promise<void> {
  await unfocus();
  await expect.soft(page).toHaveScreenshot(`${name}.png`);
}
/** One element, with a margin of `pad` px around it. */
async function shotOf(name: string, el: Locator, pad = 12): Promise<void> {
  await unfocus();
  const box = (await el.boundingBox())!;
  await expect.soft(page).toHaveScreenshot(`${name}.png`, {
    clip: {
      x: Math.max(0, box.x - pad),
      y: Math.max(0, box.y - pad),
      width: Math.min(VIEWPORT.width, box.width + 2 * pad),
      height: Math.min(VIEWPORT.height, box.height + 2 * pad),
    },
  });
}

test.beforeAll(async ({ browser }, testInfo) => {
  testInfo.setTimeout(600_000);
  [design] = (await expectedDesigns('anthropic')) as [Project];
  const images = (process.env.E2E_IMAGES ?? 'local') as 'local' | 'ghcr';
  stack = await startStack({ setup: 'claude', images, version: process.env.E2E_VERSION });
  const context = await browser.newContext({
    viewport: VIEWPORT,
    colorScheme: 'light',
    locale: 'en-US',
    timezoneId: 'UTC',
  });
  page = await context.newPage();
  // Times shown in the app don't change between runs: the page's clock (versions) and the
  // time the gateway stamps on a second opinion.
  await page.clock.setFixedTime(new Date(FIXED_TIME));
  await page.route('**/api/ai/review', async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { opinion?: { createdAt: string } };
    if (body.opinion) body.opinion.createdAt = FIXED_TIME;
    await route.fulfill({ response: res, json: body });
  });
});

// eslint-disable-next-line no-empty-pattern
test.afterAll(async ({}) => {
  await page?.context().close();
  await stack?.stop();
});

/*
 * One test with a step per part of the manual: the walk is one journey on one stack, and a
 * changed screen (a soft failure) must not skip the steps after it.
 */
test('manual screenshots', async () => {
  test.setTimeout(900_000);
  await test.step('setup wizard', async () => {
    const next = page.getByRole('button', { name: 'Next', exact: true });
    await page.goto(stack.setupUrl);
    await expect(page.getByRole('heading', { name: 'Welcome' })).toBeVisible();
    // The setup code is random per start: show a fixed example, then put the real one back.
    const code = page.getByRole('textbox', { name: 'Setup code' });
    const real = await code.inputValue();
    await code.fill('3f9c2a7be41d');
    await shot('setup-1-welcome');
    await code.fill(real);
    await next.click();
    await expect(page.getByRole('heading', { name: 'AI providers' })).toBeVisible();
    await enterKey(page, 'anthropic', FAKE_KEYS.anthropic);
    await shot('setup-2-keys');
    await next.click();
    await expect(page.getByRole('heading', { name: 'Models' })).toBeVisible();
    await shot('setup-3-models');
    await next.click();
    await expect(page.getByRole('heading', { name: 'Limits' })).toBeVisible();
    await shot('setup-4-limits');
    await next.click();
    await expect(page.getByRole('heading', { name: 'Review' })).toBeVisible();
    await shot('setup-5-review');
    await page.getByRole('button', { name: 'Finish setup' }).click();
    await page.getByRole('link', { name: 'Open the editor' }).click();
    await expect(page.getByPlaceholder('Describe your application')).toBeVisible();
    await page.waitForTimeout(1000); // icons and the first layout settle
    await fit();
    await shot('editor-first-start');
  });

  await test.step('generate', async () => {
    await page.getByPlaceholder('Describe your application').fill(PROMPTS.anthropic[0]!);
    await page.getByRole('button', { name: 'Serverless-first' }).click();
    await shotOf('generate-form', page.locator('.side .generate'));
    await page.getByRole('button', { name: 'Generate', exact: true }).click();
    const questions = page.getByRole('region', { name: 'Clarify before drawing' });
    const done = page.getByRole('status').filter({ hasText: 'New diagram generated' });
    // The untouched sample is replaced without asking.
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(questions.or(done)).toBeVisible({ timeout: GENERATION_TIMEOUT_MS });
    if (await questions.isVisible()) {
      await shot('generate-questions');
      await questions.getByRole('button', { name: 'Continue' }).click();
    }
    await expect(done).toBeVisible({ timeout: GENERATION_TIMEOUT_MS });
    await expectNodes(page, design);
    await done.getByRole('button', { name: 'Dismiss' }).click();
    await fit();
    await shot('editor-design');
  });

  await test.step('checks', async () => {
    // An unconnected queue added by hand gets a marker (VR-026, and VR-013 with no requirement).
    await canvas(page)
      .locator('.react-flow__pane')
      .click({ position: { x: 5, y: 5 } });
    await openWindow(page, 'Add');
    await page.getByRole('searchbox', { name: 'Search services' }).fill('sqs');
    await page.getByRole('button', { name: 'Add Amazon SQS', exact: true }).click();
    await page.getByRole('searchbox', { name: 'Search services' }).fill('');
    await closeWindows(page);
    const marked = canvas(page).locator('.react-flow__node:has(.mark-warning)').first();
    await expect(marked).toBeVisible();
    // Zoom in on it (the wheel zooms around the pointer), take the close-up, then fit again.
    const box = (await marked.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < 4; i++) {
      await page.mouse.wheel(0, -200);
      await page.waitForTimeout(150);
    }
    await page.waitForTimeout(400);
    await shotOf('check-marker', marked, 24);
    await fit();
    await openWindow(page, 'Checks');
    await fit();
    await shot('checks-window');
    await shotOf('checks-list', page.getByRole('region', { name: 'Checks', exact: true }), 4);
    await closeWindows(page);
  });

  await test.step('second opinion', async () => {
    const replies = REVIEW_FIXTURES().anthropic;
    await enqueue(stack.control, 'anthropic', replies.questions);
    await enqueue(stack.control, 'anthropic', replies.advice);
    await page.getByRole('banner').getByRole('button', { name: 'Get a second opinion' }).click();
    const questions = page.getByRole('region', { name: 'Second opinion questions' });
    await expect(questions).toBeVisible({ timeout: GENERATION_TIMEOUT_MS });
    await questions.getByRole('button', { name: 'Under 100' }).click();
    await page.mouse.move(0, 0);
    await page.waitForTimeout(300); // the chips' colour transition
    await shotOf('opinion-questions', questions, 8);
    await questions.getByRole('button', { name: 'Continue' }).click();

    const opinion = page.getByRole('region', { name: 'Second opinion', exact: true });
    await expect(opinion.locator('.advice')).toHaveCount(3, { timeout: GENERATION_TIMEOUT_MS });
    await fit();
    await shot('opinion-window');
    await shotOf('opinion-item', opinion.locator('.advice').first(), 6);

    // Dismissing asks for a reason (optional).
    const waf = opinion
      .locator('.advice')
      .filter({ hasText: 'WAF protects only a REST API stage' });
    await waf.scrollIntoViewIfNeeded();
    await waf.getByRole('button', { name: 'Dismiss' }).click();
    await waf.getByRole('textbox', { name: /^Why dismiss/ }).fill('We already use a REST API');
    await waf.locator('.advice-dismiss').scrollIntoViewIfNeeded();
    await shotOf('opinion-dismiss', waf.locator('.advice-dismiss'), 8);
    await waf.getByRole('button', { name: 'Dismiss' }).click();
    await expect(waf.getByRole('button', { name: 'Reopen' })).toBeVisible();
    await closeWindows(page);

    // The marker of a component with advice, and its Details.
    const marked = canvas(page).locator('.react-flow__node:has(.advice-mark)').first();
    await expect(marked).toBeVisible();
    await marked.click();
    const details = page.getByRole('region', { name: 'Details' });
    await expect(details.getByText('Advice', { exact: true }).first()).toBeVisible();
    await details.locator('.about').scrollIntoViewIfNeeded();
    await shotOf('details-advice', details.locator('.about'), 8);
    const box = (await marked.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < 4; i++) {
      await page.mouse.wheel(0, -200);
      await page.waitForTimeout(150);
    }
    await page.waitForTimeout(400);
    await shotOf('advice-marker', marked, 24);
    await canvas(page)
      .locator('.react-flow__pane')
      .click({ position: { x: 5, y: 5 } });
    await fit();
  });

  await test.step('edit by hand', async () => {
    await openWindow(page, 'Add');
    await page.getByRole('searchbox', { name: 'Search services' }).fill('queue');
    await shotOf('add-window', page.getByRole('region', { name: 'Add', exact: true }), 4);
    await page.getByRole('searchbox', { name: 'Search services' }).fill('');
    await closeWindows(page);

    // A component with settings, selected: Details shows its settings.
    const withSettings = new Set(
      awsCatalog.features.filter((f) => f.appliesTo === 'node').map((f) => f.serviceId),
    );
    const node = design.nodes.find((n) => n.serviceId && withSettings.has(n.serviceId))!;
    await canvas(page).getByText(node.label, { exact: true }).first().click();
    const details = page.getByRole('region', { name: 'Details' });
    await expect(details).toBeVisible();
    await shotOf('details-component', details, 8);
    const settings = details.locator('.settings');
    await settings.scrollIntoViewIfNeeded();
    await shotOf('details-settings', settings, 10);

    // A connector with settings.
    const edgeServices = new Set(
      awsCatalog.features.filter((f) => f.appliesTo === 'edge').map((f) => f.serviceId),
    );
    const serviceOf = (id: string) => design.nodes.find((n) => n.id === id)?.serviceId ?? '';
    // Prefer the connectors whose settings mean the most: CDN → bucket, then queue → function.
    const pairs = [
      ['aws.cloudfront', 'aws.s3'],
      ['aws.sqs', 'aws.lambda'],
    ];
    const edge =
      pairs
        .map(([from, to]) =>
          design.edges.find((e) => serviceOf(e.source) === from && serviceOf(e.target) === to),
        )
        .find(Boolean) ??
      design.edges.find(
        (e) => edgeServices.has(serviceOf(e.source)) || edgeServices.has(serviceOf(e.target)),
      );
    if (edge) {
      await clickEdge(page, edge.id);
      await expect(details.getByText('Connection')).toBeVisible();
      await shotOf('details-connector', details, 8);
    }
    await canvas(page)
      .locator('.react-flow__pane')
      .click({ position: { x: 5, y: 5 } });
  });

  await test.step('versions, model, export, panel and theme', async () => {
    await openWindow(page, 'Versions');
    await shotOf('versions-window', page.getByRole('region', { name: 'Versions', exact: true }), 4);
    await closeWindows(page);

    // Generate on a diagram with a second opinion asks first, and names what is kept.
    await page.getByPlaceholder('Describe your application').fill(PROMPTS.anthropic[0]!);
    await page.getByRole('button', { name: 'Generate', exact: true }).click();
    const warning = page.getByRole('dialog').filter({ hasText: 'will be saved in Versions' });
    await expect(warning).toBeVisible();
    await shotOf('replace-warning', warning, 4);
    await warning.getByRole('button', { name: 'Cancel' }).click();
    await expect(warning).toBeHidden();

    await openWindow(page, 'AI model');
    await shotOf('model-window', page.getByRole('region', { name: 'AI model', exact: true }), 4);
    await closeWindows(page);

    await page.getByText('Export', { exact: true }).click();
    await shotOf('export-menu', page.locator('.menu-items'), 40);
    await page.keyboard.press('Escape');

    await shotOf('toolbar', page.getByRole('banner'), 0);

    await page.getByRole('button', { name: 'Side panel' }).click();
    await fit();
    await shot('editor-canvas-only');
    await page.getByRole('button', { name: 'Side panel' }).click();

    await page.getByRole('button', { name: 'Dark mode' }).click();
    await fit();
    await shot('editor-dark');
    await page.getByRole('button', { name: 'Dark mode' }).click();
  });
});
