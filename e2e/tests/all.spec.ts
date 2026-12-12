/**
 * All providers: setup with Anthropic typed in the wizard and OpenAI and Gemini from `.env`,
 * then one generation per provider whose first AI call is answered 429 — the gateway retries
 * and the design still arrives. Then a second opinion on the last design, with the hand-written
 * replies of fixtures/review.json.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { awsCatalog } from '@cloudarchitect/catalog';
import { migrateProject, Project } from '@cloudarchitect/domain';
import { toMermaid } from '../../apps/web/src/mermaid.ts';
import { expect, test, type Page, type Request } from '@playwright/test';
import { FAKE_KEYS, startStack, type Stack } from '../src/stack.ts';
import { PROMPTS } from '../src/prompts.ts';
import { REVIEW_FIXTURES, type Provider } from '../fake-ai/fixtures.ts';
import {
  CANVAS_TIMEOUT_MS,
  canvas,
  closeWindows,
  download,
  enqueue,
  expectedDesigns,
  expectNodes,
  fakeLog,
  failNext,
  finishWizard,
  generate,
  GENERATION_TIMEOUT_MS,
  openWindow,
  resetFake,
  selectModel,
} from './helpers.ts';

test.describe.configure({ mode: 'serial' });

let stack: Stack;
let page: Page;

const MODEL_LABEL: Record<Provider, string> = {
  anthropic: 'Claude Haiku 5.5',
  openai: 'GPT-6.1 Sol',
  google: 'Gemini 4 Argon',
};

/** A key check lists the provider's models; everything else is a generation call. */
const isModelsList = (path: string) => path.endsWith('/models');

test.beforeAll(async ({ browser }, testInfo) => {
  // A local image build on a cold cache takes several minutes.
  testInfo.setTimeout(600_000);
  const images = (process.env.E2E_IMAGES ?? 'local') as 'local' | 'ghcr';
  stack = await startStack({ setup: 'all', images, version: process.env.E2E_VERSION });
  // Once, before anything reaches the fake server; each provider's replay is used once.
  await resetFake(stack.control);
  page = await (await browser.newContext()).newPage();
});

// Playwright requires the fixtures argument to be a destructuring pattern.
// eslint-disable-next-line no-empty-pattern
test.afterAll(async ({}, testInfo) => {
  await page?.context().close();
  if (!stack) return;
  try {
    await writeFile(testInfo.outputPath('compose.log'), await stack.logs());
  } finally {
    await stack.stop();
  }
});

test('setup', async () => {
  await page.goto(stack.setupUrl);
  await finishWizard(page, {
    typeKeys: { anthropic: FAKE_KEYS.anthropic },
    offered: ['Claude Haiku 5.5', 'Claude Sonnet 5.5', 'GPT-6.1 Sol', 'Gemini 4 Argon'],
    enable: ['Claude Haiku 5.5', 'GPT-6.1 Sol', 'Gemini 4 Argon'],
  });
});

/** The busy banner over the top of the canvas (generation or second opinion). */
const banner = () => page.getByRole('region', { name: 'Architecture canvas' }).getByRole('status');

test('the busy banner shows the generation step, and its Cancel stops the generation', async () => {
  // Held, then dropped: the request never reaches the fake AI, so no replay is used up. The
  // handler must finish before unroute, or the still-paused request would go through.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let dropped = () => {};
  const handled = new Promise<void>((resolve) => (dropped = resolve));
  // A function, not a glob: only this exact path (not /continue), whatever the host.
  const url = (u: URL) => u.pathname === '/api/ai/generate';
  const calls = (await fakeLog(stack.control)).length;
  await page.route(url, async (route) => {
    await held;
    await route.abort().catch(() => {});
    dropped();
  });
  await page.getByPlaceholder('Describe your application').fill(PROMPTS.anthropic[0]!);
  await page.getByRole('button', { name: 'Generate', exact: true }).click();

  await expect(banner()).toContainText('Reading your description…');
  await expect(banner()).toContainText(/\d+ s/);
  // The Generate button stays in place, disabled, with a spinner.
  const button = page.getByRole('button', { name: 'Generate', exact: true });
  await expect(button).toBeDisabled();
  await expect(button).toHaveAttribute('aria-busy', 'true');

  await banner().getByRole('button', { name: 'Cancel' }).click();
  await expect(banner()).toHaveCount(0);
  const toast = page.getByRole('status').filter({ hasText: 'Generation cancelled.' });
  await expect(toast).toBeVisible();
  await expect(button).toBeEnabled();
  release();
  await handled;
  await page.unroute(url);
  await toast.getByRole('button', { name: 'Dismiss' }).click();
  expect((await fakeLog(stack.control)).length).toBe(calls);
});

for (const provider of ['anthropic', 'openai', 'google'] as const) {
  test(`${provider} after a 429`, async () => {
    const [expected] = await expectedDesigns(provider);
    const before = (await fakeLog(stack.control)).length;
    await failNext(stack.control, provider, 429);

    await selectModel(page, MODEL_LABEL[provider]);
    await generate(page, PROMPTS[provider][0]);
    await expect(page.getByRole('banner').getByText(expected!.name, { exact: true })).toBeVisible();
    await expectNodes(page, expected!);
    // The generation error (App.tsx `.alert`); the icon and storage notices are alerts too.
    await expect(page.getByRole('alert').and(page.locator('.alert'))).toHaveCount(0);

    const calls = (await fakeLog(stack.control)).slice(before).filter((c) => !isModelsList(c.path));
    await test.info().attach('fake-ai-log.json', {
      body: JSON.stringify(calls, null, 2),
      contentType: 'application/json',
    });
    expect(calls.every((c) => c.provider === provider)).toBe(true);
    expect(calls.map((c) => c.status).slice(0, 2)).toEqual([429, 200]);
    expect(calls.slice(1).every((c) => c.status === 200)).toBe(true);
  });
}

test('second opinion: questions, answers, advice, dismiss, undo keeps advice', async () => {
  const replies = REVIEW_FIXTURES().anthropic;
  await selectModel(page, MODEL_LABEL.anthropic);
  await enqueue(stack.control, 'anthropic', replies.questions);
  await enqueue(stack.control, 'anthropic', replies.advice);
  const bodies: Record<string, unknown>[] = [];
  const onRequest = (r: Request) => {
    if (r.url().endsWith('/api/ai/review'))
      bodies.push(r.postDataJSON() as Record<string, unknown>);
  };
  page.on('request', onRequest);

  // Hold the first call until the banner is checked; unroute only once it has been sent on.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let sent = () => {};
  const passed = new Promise<void>((resolve) => (sent = resolve));
  const url = (u: URL) => u.pathname === '/api/ai/review';
  await page.route(url, async (route) => {
    await held;
    await route.continue();
    sent();
  });
  const ask = page.getByRole('banner').getByRole('button', { name: 'Get a second opinion' });
  await ask.click();
  await expect(banner()).toContainText('Getting a second opinion…');
  await expect(banner().getByRole('button', { name: 'Cancel' })).toBeVisible();
  await expect(ask).toHaveAttribute('aria-busy', 'true');
  release();
  await passed;
  await page.unroute(url);
  const questions = page.getByRole('region', { name: 'Second opinion questions' });
  await expect(questions).toBeVisible({ timeout: GENERATION_TIMEOUT_MS });
  await expect(questions.getByText('How many bookings a day do you expect?')).toBeVisible();
  // Answer the first question, leave the second at Skip.
  await questions.getByRole('button', { name: 'Under 100' }).click();
  await questions.getByRole('button', { name: 'Continue' }).click();

  const opinion = page.getByRole('region', { name: 'Second opinion', exact: true });
  await expect(opinion).toBeVisible({ timeout: GENERATION_TIMEOUT_MS });
  const items = opinion.locator('.advice');
  await expect(items).toHaveCount(3);
  await expect(
    opinion.getByText('C-traffic-pattern: How many bookings a day do you expect? Under 100'),
  ).toBeVisible();
  page.off('request', onRequest);
  expect(bodies.map((b) => [b.mode, b.skipped])).toEqual([
    ['ask-allowed', []],
    ['advice-only', ['cost-sensitivity']],
  ]);
  expect((bodies[1]!.questionsAsked as { topic: string }[]).map((q) => q.topic)).toEqual([
    'traffic-pattern',
    'cost-sensitivity',
  ]);
  await expect(canvas(page).locator('.advice-mark').first()).toBeVisible();

  const waf = items.filter({ hasText: 'WAF protects only a REST API stage' });
  await waf.getByRole('button', { name: 'Dismiss' }).click();
  await waf.getByRole('textbox', { name: /^Why dismiss/ }).fill('We already use a REST API');
  await waf.getByRole('button', { name: 'Dismiss' }).click();
  await expect(waf.getByText('We already use a REST API')).toBeVisible();
  await expect(waf.getByRole('button', { name: 'Reopen' })).toBeVisible();

  // Undo takes back the answer (a requirement), never the advice or its statuses.
  await page.getByRole('banner').getByRole('button', { name: 'Undo' }).click();
  await expect(opinion.getByText('C-traffic-pattern: removed requirement')).toBeVisible();
  await expect(items).toHaveCount(3);
  await expect(waf.getByRole('button', { name: 'Reopen' })).toBeVisible();
  await closeWindows(page);
});

test('regenerate warns and keeps advice in Versions', async () => {
  await selectModel(page, MODEL_LABEL.anthropic);
  // An unconnected queue added by hand brings checks; the warning counts the ones the Checks
  // button shows.
  await openWindow(page, 'Add');
  await page.getByRole('searchbox', { name: 'Search services' }).fill('sqs');
  await page.getByRole('button', { name: 'Add Amazon SQS', exact: true }).click();
  await closeWindows(page);
  const checksLabel = await page.getByRole('button', { name: /^Checks \(\d+\)$/ }).textContent();
  const checks = Number(/\d+/.exec(checksLabel!)![0]);
  expect(checks).toBeGreaterThan(0);
  await page.getByPlaceholder('Describe your application').fill(PROMPTS.anthropic[0]);
  await page.getByRole('button', { name: 'Generate', exact: true }).click();

  const dialog = page.getByRole('dialog');
  const counted = checks === 1 ? '1 check' : `${checks} checks`;
  await expect(dialog).toContainText(
    `This diagram has a second opinion. The current diagram, its ${counted} and 3 pieces of advice will be saved in Versions.`,
  );
  await dialog.getByRole('button', { name: 'Replace' }).click();

  const questions = page.getByRole('region', { name: 'Clarify before drawing' });
  const done = page.getByRole('status').filter({ hasText: 'New diagram generated' });
  await expect(questions.or(done)).toBeVisible({ timeout: GENERATION_TIMEOUT_MS });
  if (await questions.isVisible())
    await questions.getByRole('button', { name: 'Continue' }).click();
  await expect(done).toBeVisible({ timeout: GENERATION_TIMEOUT_MS });
  // The new diagram has no advice marks.
  await expect(canvas(page).locator('.advice-mark')).toHaveCount(0);

  await openWindow(page, 'Versions');
  const versions = page.getByRole('region', { name: 'Versions', exact: true });
  await expect(versions.getByText(/· 3 advice \(0 done\)$/).first()).toBeVisible();
  await versions.getByRole('button', { name: 'Restore', exact: true }).first().click();

  await openWindow(page, 'Second opinion');
  const opinion = page.getByRole('region', { name: 'Second opinion', exact: true });
  await expect(opinion.locator('.advice')).toHaveCount(3);
  await expect(canvas(page).locator('.advice-mark').first()).toBeVisible();

  // Import asks too: Cancel changes nothing, Replace keeps the current diagram as a version.
  await closeWindows(page);
  const exported = await download(page, 'JSON project');
  const file = { name: 'export.json', mimeType: 'application/json', buffer: exported };
  const warning = page.getByRole('dialog').filter({ hasText: 'will be saved in Versions' });
  await page.locator('input[type="file"]').setInputFiles(file);
  await expect(warning).toContainText('3 pieces of advice');
  await warning.getByRole('button', { name: 'Cancel' }).click();
  await expect(warning).toBeHidden();
  const versionsBefore = await page
    .getByRole('button', { name: /^Versions \(\d+\)$/ })
    .textContent();
  await page.locator('input[type="file"]').setInputFiles(file);
  await warning.getByRole('button', { name: 'Replace' }).click();
  await expect(warning).toBeHidden();
  await expect(page.getByRole('button', { name: /^Versions \(\d+\)$/ })).not.toHaveText(
    versionsBefore!,
  );
  await expect(canvas(page).locator('.advice-mark').first()).toBeVisible();
  await closeWindows(page);
});

test('export with history and import restores versions', async () => {
  const count = async () =>
    Number(
      (await page.getByRole('button', { name: /^Versions \(\d+\)$/ }).textContent())!.match(
        /\d+/,
      )![0],
    );
  const before = await count();
  expect(before).toBeGreaterThan(0);

  const withHistory = JSON.parse((await download(page, 'JSON project')).toString());
  expect(withHistory.versions).toHaveLength(before);

  // Unchecked, the file is the plain project; the choice is remembered.
  await page.getByText('Export', { exact: true }).click();
  await page.getByRole('checkbox', { name: 'Include version history' }).uncheck();
  await page.keyboard.press('Escape');
  const plain = JSON.parse((await download(page, 'JSON project')).toString());
  expect(plain).not.toHaveProperty('versions');
  await page.getByText('Export', { exact: true }).click();
  await page.getByRole('checkbox', { name: 'Include version history' }).check();
  await page.keyboard.press('Escape');

  // Clear the stored versions, then import the file: the history comes back.
  await page.evaluate(`new Promise((resolve, reject) => {
    const req = indexedDB.open('cloudarchitect');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const t = req.result.transaction('versions', 'readwrite');
      t.objectStore('versions').clear();
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
    };
  })`);
  await page.locator('input[type="file"]').setInputFiles({
    name: 'export.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(withHistory)),
  });
  const warning = page.getByRole('dialog').filter({ hasText: 'will be saved in Versions' });
  await warning.getByRole('button', { name: 'Replace' }).click();
  await expect(warning).toBeHidden();
  // The current diagram is kept as one more version, so the count is the file's plus one (capped at 10).
  await expect(page.getByRole('button', { name: /^Versions \(\d+\)$/ })).toHaveText(
    `Versions (${Math.min(before + 1, 10)})`,
  );
});

test('a tool window is resized by its handle and keeps the width after a reload', async () => {
  await openWindow(page, 'Second opinion');
  const win = page.getByRole('region', { name: 'Second opinion', exact: true });
  const handle = page.getByRole('separator', { name: 'Resize Second opinion' });
  const width = async () => Math.round((await win.boundingBox())!.width);
  expect(await width()).toBe(320);
  await expect(handle).toHaveAttribute('aria-valuenow', '320');
  await expect(handle).toHaveAttribute('aria-valuemin', '280');

  const box = (await handle.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 100, y, { steps: 5 });
  await page.mouse.move(box.x + box.width / 2 + 200, y, { steps: 5 });
  await page.mouse.up();
  await expect.poll(width).toBeGreaterThanOrEqual(510);
  const dragged = await width();
  expect(dragged).toBeLessThanOrEqual(530);
  await expect(handle).toHaveAttribute('aria-valuenow', String(dragged));

  // The arrow keys step 16 px.
  await handle.focus();
  await page.keyboard.press('ArrowLeft');
  await expect.poll(width).toBe(dragged - 16);

  await page.reload();
  // Open windows are remembered too.
  await expect(win).toBeVisible({ timeout: CANVAS_TIMEOUT_MS });
  await expect.poll(width).toBe(dragged - 16);

  // Double-click: back to the default width, also after a reload.
  await handle.dblclick();
  await expect.poll(width).toBe(320);
  await page.reload();
  await expect(win).toBeVisible({ timeout: CANVAS_TIMEOUT_MS });
  expect(await width()).toBe(320);
  await closeWindows(page);
});

/** Mermaid's own parser, loaded into a blank page (the app does not ship Mermaid). */
async function mermaidParses(texts: string[]): Promise<string[]> {
  const blank = await page.context().newPage();
  try {
    await blank.addScriptTag({
      path: fileURLToPath(
        new URL('../../apps/web/node_modules/mermaid/dist/mermaid.min.js', import.meta.url),
      ),
    });
    return await blank.evaluate(async (all) => {
      const failures: string[] = [];
      for (const t of all) {
        try {
          await (
            globalThis as unknown as { mermaid: { parse(t: string): Promise<unknown> } }
          ).mermaid.parse(t);
        } catch (e) {
          failures.push(String(e));
        }
      }
      return failures;
    }, texts);
  } finally {
    await blank.close();
  }
}

test('Mermaid export downloads a .mmd that Mermaid parses', async () => {
  await page.getByText('Export', { exact: true }).click();
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Mermaid (.mmd)' }).click(),
  ]);
  expect(file.suggestedFilename()).toMatch(/\.mmd$/);
  const text = readFileSync((await file.path())!, 'utf8');
  expect(text.startsWith('flowchart LR\n')).toBe(true);
  expect(text).toContain('subgraph');
  expect(await mermaidParses([text])).toEqual([]);
});

test('Mermaid parses escaped labels and every gallery example', async () => {
  const nasty = 'Say "hi" [x] | y # z ; w\nnext (a) {b}';
  const svc = awsCatalog.services[0]!.id;
  const hard = Project.parse({
    schemaVersion: '1.5.0',
    projectId: 'p',
    name: 'P',
    revision: 0,
    providerContext: ['aws'],
    catalogSnapshot: { aws: awsCatalog.manifest.catalogVersion },
    iconPackSnapshot: {},
    requirements: [],
    containers: [{ id: 'c.1', kind: 'group', label: nasty }],
    nodes: [
      {
        id: 'a-b.c',
        provider: 'aws',
        serviceId: svc,
        label: nasty,
        containerId: 'c.1',
        requirementIds: [],
        position: { x: 0, y: 0 },
      },
      {
        id: 'd',
        provider: 'aws',
        serviceId: svc,
        label: nasty,
        requirementIds: [],
        position: { x: 0, y: 0 },
      },
    ],
    edges: [
      { id: 'e', source: 'a-b.c', target: 'd', kind: 'invoke', label: nasty, requirementIds: [] },
    ],
  });
  const dir = fileURLToPath(new URL('../../docs/examples/', import.meta.url));
  const gallery = readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => migrateProject(JSON.parse(readFileSync(dir + f, 'utf8'))));
  expect(gallery.length).toBeGreaterThan(0);
  expect(await mermaidParses([hard, ...gallery].map((p) => toMermaid(p, awsCatalog)))).toEqual([]);
});
