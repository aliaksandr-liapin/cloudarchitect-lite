/**
 * Browser steps shared by the journey specs (claude, gemini, all): the setup wizard, one
 * generation, file downloads, and the designs the recorded fixtures are expected to produce.
 */
import { readFile } from 'node:fs/promises';
import { expect, type Locator, type Page } from '@playwright/test';
import { PROVIDER_LABEL, type Project } from '@cloudarchitect/domain';
import { anthropicClient, googleClient, openaiClient } from '@cloudarchitect/generator';
import type { LlmClient } from '@cloudarchitect/generator';
import { loadFixtures, type Provider, type RecordedResponse } from '../fake-ai/fixtures.ts';
import { startFakeAi } from '../fake-ai/server.ts';
import { design, PROMPTS } from '../src/prompts.ts';

/**
 * A generation (extraction, questions, design, repair) through the fake server takes seconds;
 * the margin covers a slow CI machine. Below the per-test timeout in playwright.config.ts.
 */
export const GENERATION_TIMEOUT_MS = 90_000;

/**
 * Canvas nodes after a generate, import, restore or reload: React Flow hides nodes until it
 * re-measures them, while the route recovery runs ELK on the main thread — slow under CPU load.
 */
export const CANVAS_TIMEOUT_MS = 30_000;

/** Rewinds the fake AI server: replay cursors, injected faults, rejected keys and the call log. */
export async function resetFake(control: string): Promise<void> {
  const res = await fetch(`${control}/reset`, { method: 'POST' });
  if (!res.ok) throw new Error(`fake-ai /reset answered ${res.status}`);
}

/** Makes the fake server answer the key check for `key` with the provider's "invalid key" error. */
export async function rejectKey(control: string, key: string): Promise<void> {
  const res = await fetch(`${control}/reject-key`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key }),
  });
  if (!res.ok) throw new Error(`fake-ai /reject-key answered ${res.status}`);
}

export const keyField = (page: Page, p: Provider): Locator =>
  page.getByLabel(`${PROVIDER_LABEL[p]} API key`);

/** A provider's card on the AI providers step: its heading's parent (the card has no role). */
const providerCard = (page: Page, p: Provider): Locator =>
  page.getByRole('heading', { name: PROVIDER_LABEL[p], exact: true }).locator('..');

/** Types a key on the AI providers step and checks it; the check must pass. */
export async function enterKey(page: Page, p: Provider, key: string): Promise<void> {
  await keyField(page, p).fill(key);
  const card = providerCard(page, p);
  await card.getByRole('button', { name: 'Check key' }).click();
  await expect(card.getByText('✓ Key works')).toBeVisible();
}

/**
 * Walks the wizard from the page it is on (Welcome, opened with the setup link) to the editor:
 * AI providers (checking that `envKeys` show as set by the environment, typing and checking
 * `typeKeys`), Models (checking that exactly `offered` are listed and `preselected` are ticked and
 * locked, then ticking `enable`), Limits, Review, Finish setup, Open the editor.
 */
export async function finishWizard(
  page: Page,
  opts: {
    envKeys?: Provider[];
    typeKeys?: Partial<Record<Provider, string>>;
    offered?: string[];
    preselected?: string[];
    enable?: string[];
  } = {},
): Promise<void> {
  const next = page.getByRole('button', { name: 'Next', exact: true });
  await expect(page.getByRole('heading', { name: 'Welcome' })).toBeVisible();
  await next.click();

  await expect(page.getByRole('heading', { name: 'AI providers' })).toBeVisible();
  for (const p of opts.envKeys ?? []) {
    await expect(
      providerCard(page, p).getByText('✓ Set by environment (.env). Nothing to enter here.'),
    ).toBeVisible();
    await expect(keyField(page, p)).toHaveCount(0);
  }
  for (const [p, key] of Object.entries(opts.typeKeys ?? {}) as [Provider, string][]) {
    await enterKey(page, p, key);
  }
  await next.click();

  await expect(page.getByRole('heading', { name: 'Models' })).toBeVisible();
  if (opts.offered) {
    await expect(page.getByRole('checkbox')).toHaveCount(opts.offered.length);
    for (const label of opts.offered) {
      await expect(page.getByRole('checkbox', { name: label, exact: true })).toBeVisible();
    }
  }
  for (const label of opts.preselected ?? []) {
    const box = page.getByRole('checkbox', { name: label, exact: true });
    await expect(box).toBeChecked();
    await expect(box).toBeDisabled();
  }
  for (const label of opts.enable ?? []) {
    await page.getByRole('checkbox', { name: label, exact: true }).check();
  }
  await next.click();

  await expect(page.getByRole('heading', { name: 'Limits' })).toBeVisible();
  await next.click();

  await expect(page.getByRole('heading', { name: 'Review' })).toBeVisible();
  await page.getByRole('button', { name: 'Finish setup' }).click();

  await expect(page.getByRole('heading', { name: 'You are all set' })).toBeVisible();
  await page.getByRole('link', { name: 'Open the editor' }).click();
  await expect(page.getByRole('button', { name: 'Import JSON' })).toBeVisible();
}

/** One call the fake server answered, as listed by its `/log`. */
export interface FakeCall {
  provider: Provider;
  path: string;
  status: number;
}

/** Makes the fake server answer the next generation call of `provider` with `status`. */
export async function failNext(control: string, provider: Provider, status: number): Promise<void> {
  const res = await fetch(`${control}/fail-next`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ provider, status }),
  });
  if (!res.ok) throw new Error(`fake-ai /fail-next answered ${res.status}`);
}

/** Makes the fake server answer the next call of `provider` with `response`, before the replay. */
export async function enqueue(
  control: string,
  provider: Provider,
  response: RecordedResponse,
): Promise<void> {
  const res = await fetch(`${control}/enqueue`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ provider, response }),
  });
  if (!res.ok) throw new Error(`fake-ai /enqueue answered ${res.status}`);
}

/** The calls the fake server answered since the last reset, oldest first. */
export async function fakeLog(control: string): Promise<FakeCall[]> {
  const res = await fetch(`${control}/log`);
  if (!res.ok) throw new Error(`fake-ai /log answered ${res.status}`);
  return (await res.json()) as FakeCall[];
}

/** Opens a tool window from its toolbar toggle, unless it is already open. */
export async function openWindow(
  page: Page,
  name: 'Add' | 'Checks' | 'Second opinion' | 'Versions' | 'AI model',
): Promise<void> {
  // Checks, Second opinion and Versions toggles carry a count, e.g. "Checks (3)".
  const toggle = page
    .getByRole('banner')
    .getByRole('button', { name: new RegExp(`^${name}( \\(\\d+\\))?$`) });
  if ((await toggle.getAttribute('aria-pressed')) === 'false') await toggle.click();
  await expect(page.getByRole('region', { name, exact: true })).toBeVisible();
}

/** Closes every open tool window, so none covers the canvas. */
export async function closeWindows(page: Page): Promise<void> {
  const close = page.getByRole('button', {
    name: /^Close (Add|Checks|Second opinion|Versions|AI model)$/,
  });
  while ((await close.count()) > 0) await close.first().click();
}

/**
 * Opens the editor's "AI model" window if needed and presses `label`'s select button. The
 * buttons all read "Use" or "Selected", so the button is found by its column: the model's
 * column header in the provider's comparison table.
 */
export async function selectModel(page: Page, label: string): Promise<void> {
  const table = page
    .getByRole('table')
    .filter({ has: page.getByRole('columnheader', { name: label, exact: true }) });
  await openWindow(page, 'AI model');
  const headers = await table.getByRole('columnheader').allTextContents();
  // The first column header is the empty one above the row labels.
  const button = table.getByRole('button').nth(headers.indexOf(label) - 1);
  await button.click();
  await expect(button).toHaveText('Selected');
  // The window floats over the canvas; later steps click on it.
  await closeWindows(page);
}

/** Generates from `prompt`, answering the questions with their defaults ("You decide"). */
export async function generate(page: Page, prompt: string): Promise<void> {
  const done = page.getByRole('status').filter({ hasText: 'New diagram generated' });
  // A previous generation's notice would satisfy the waits below before this one has started.
  if (await done.isVisible()) await done.getByRole('button', { name: 'Dismiss' }).click();
  await expect(done).toHaveCount(0);
  await page.getByPlaceholder('Describe your application').fill(prompt);
  await page.getByRole('button', { name: 'Generate', exact: true }).click();
  const questions = page.getByRole('region', { name: 'Clarify before drawing' });
  // A diagram with something to keep (hand edits, a hand-drawn one, advice) asks first; the
  // untouched boot sample does not.
  const warning = page.getByRole('dialog').filter({ hasText: 'will be saved in Versions' });
  await expect(warning.or(questions).or(done)).toBeVisible({ timeout: GENERATION_TIMEOUT_MS });
  if (await warning.isVisible()) await warning.getByRole('button', { name: 'Replace' }).click();
  // The questions step appears only when the extraction found gaps.
  await expect(questions.or(done)).toBeVisible({ timeout: GENERATION_TIMEOUT_MS });
  if (await questions.isVisible()) {
    // Two overlays must not stack: no second opinion while generation's questions are open.
    await expect(
      page.getByRole('banner').getByRole('button', { name: 'Get a second opinion' }),
    ).toBeDisabled();
    // Hold the answer until the drawing state is checked: the questions close and the progress
    // shows in the middle of the canvas.
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let sent = () => {};
    const passed = new Promise<void>((resolve) => (sent = resolve));
    const url = '**/api/ai/generate/continue';
    await page.route(url, async (route) => {
      await held;
      await route.continue();
      sent();
    });
    await questions.getByRole('button', { name: 'Continue' }).click();
    await expect(questions).toBeHidden();
    await expect(
      page
        .getByRole('region', { name: 'Architecture canvas' })
        .getByRole('status')
        .filter({ hasText: 'Designing the architecture' }),
    ).toBeVisible();
    release();
    await passed;
    await page.unroute(url);
  }
  await expect(done).toBeVisible({ timeout: GENERATION_TIMEOUT_MS });
}

/** Saves one entry of the Export menu and returns the file's bytes. */
export async function download(
  page: Page,
  menuItem: 'PNG image' | 'SVG image' | 'JSON project' | 'Mermaid (.mmd)',
): Promise<Buffer> {
  // The menu is a <details>; its <summary> has no accessible role, so it is found by its text.
  await page.getByText('Export', { exact: true }).click();
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: menuItem }).click(),
  ]);
  const path = await file.path();
  // Image exports leave the menu open; close it so it does not cover the canvas.
  await page.keyboard.press('Escape');
  return readFile(path);
}

/** The diagram area. */
/** The diagram itself: the canvas region without the tool windows that float over it. */
export const canvas = (page: Page): Locator =>
  page.getByRole('region', { name: 'Architecture canvas' }).locator('.react-flow');

/** Asserts every node label of `project` is shown on the canvas. */
export async function expectNodes(page: Page, project: Project): Promise<void> {
  for (const label of new Set(project.nodes.map((n) => n.label))) {
    await expect(canvas(page).getByText(label, { exact: true }).first()).toBeVisible({
      timeout: CANVAS_TIMEOUT_MS,
    });
  }
}

/** Node labels of `a` that `b` does not have. */
export const onlyIn = (a: Project, b: Project): string[] => {
  const other = new Set(b.nodes.map((n) => n.label));
  return [...new Set(a.nodes.map((n) => n.label))].filter((l) => !other.has(l));
};

const CLIENT: Record<Provider, (key: string) => LlmClient> = {
  anthropic: anthropicClient,
  openai: openaiClient,
  google: googleClient,
};

/**
 * The designs the app should show for `PROMPTS[provider]`: the fixtures replayed in-process
 * through the same generator the gateway runs, so a re-recording needs no spec change.
 */
export async function expectedDesigns(provider: Provider): Promise<Project[]> {
  const ENV = ['ANTHROPIC_BASE_URL', 'OPENAI_BASE_URL', 'GOOGLE_GEMINI_BASE_URL'] as const;
  const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  const server = await startFakeAi({ fixtures: loadFixtures(), port: 0, controlPort: 0 });
  try {
    const base = `http://127.0.0.1:${server.port}`;
    process.env.ANTHROPIC_BASE_URL = base;
    process.env.OPENAI_BASE_URL = `${base}/v1`;
    process.env.GOOGLE_GEMINI_BASE_URL = base;
    const llm = CLIENT[provider]('fake-key');
    const projects: Project[] = [];
    for (const prompt of PROMPTS[provider]) projects.push(await design(llm, provider, prompt));
    return projects;
  } finally {
    await server.close();
    for (const k of ENV) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

/**
 * Clicks a connector on its own stroke: connectors leaving the same handle share their first
 * segment, so this picks a point along the path where this connector is the topmost element.
 */
export async function clickEdge(page: Page, id: string): Promise<void> {
  const path = canvas(page).locator(
    `.react-flow__edge[data-id="${id}"] path.react-flow__edge-path`,
  );
  const at = await path.evaluate((el, edgeId) => {
    // The e2e tsconfig has no DOM lib; this runs in the browser.
    type Hit = { closest(s: string): { getAttribute(n: string): string | null } | null } | null;
    const p = el as unknown as {
      getTotalLength(): number;
      getPointAtLength(l: number): { x: number; y: number };
      getScreenCTM(): { a: number; b: number; c: number; d: number; e: number; f: number } | null;
      ownerDocument: { elementFromPoint(x: number, y: number): Hit };
    };
    const m = p.getScreenCTM()!;
    const total = p.getTotalLength();
    for (const f of [0.5, 0.6, 0.4, 0.7, 0.3, 0.8, 0.2, 0.9, 0.1]) {
      const q = p.getPointAtLength(total * f);
      const x = q.x * m.a + q.y * m.c + m.e;
      const y = q.x * m.b + q.y * m.d + m.f;
      const hit = p.ownerDocument.elementFromPoint(x, y)?.closest('.react-flow__edge');
      if (hit?.getAttribute('data-id') === edgeId) return { x, y };
    }
    return undefined;
  }, id);
  if (!at) throw new Error(`no clickable point on connector ${id}`);
  await page.mouse.click(at.x, at.y);
}
