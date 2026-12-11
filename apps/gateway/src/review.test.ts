import { samples } from '@cloudarchitect/catalog';
import {
  graphContentHash,
  migrateProject,
  type Advice,
  type Project,
  type Provider,
} from '@cloudarchitect/domain';
import type { LlmClient } from '@cloudarchitect/generator';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { SetupService } from './setup.js';
import { MemorySpendStore } from './store.js';

const usage = { input: 3000, output: 900, cacheWrite: 0, cacheRead: 0 };
const bookstore: Project = migrateProject(samples.myblog);
const handDrawn: Project = { ...bookstore, requirements: [], secondOpinions: [] };
const SECRET = 'a-very-secret-requirement-text';

const questionsReply = {
  kind: 'questions',
  questions: [{ topic: 'user-scale', text: 'How many users?', suggestions: ['Under 1k', '10k+'] }],
  advice: [],
  resolvedAdviceIds: [],
};
const adviceReply = {
  kind: 'advice',
  questions: [],
  advice: [
    {
      area: 'cost',
      title: 'Fits a small blog',
      noticed: 'One table.',
      whyHere: 'Traffic is low.',
      action: 'Use on-demand capacity.',
      requirementIds: [bookstore.requirements[0]!.id],
      nodeIds: [],
      edgeIds: [],
      containerIds: [],
      factRefs: [],
      docRefs: [],
    },
  ],
  resolvedAdviceIds: [],
};

function setup(
  reply: unknown = adviceReply,
  text?: string,
  env: Record<string, string> = {},
  withSetup?: SetupService,
) {
  const store = new MemorySpendStore();
  const logs: Record<string, unknown>[] = [];
  let calls = 0;
  const llm: LlmClient = async () => (
    calls++,
    {
      text: text ?? JSON.stringify(reply),
      usage,
      stopReason: 'end_turn',
    }
  );
  const config = loadConfig({
    CLIENT_KEY_SALT: 'test-salt-0123456789',
    ANTHROPIC_API_KEY: 'sk-ant-test-not-a-real-key',
    ...env,
  });
  const app = createApp({
    config: withSetup ? () => withSetup.config() : config,
    setup: withSetup,
    store,
    log: (e) => logs.push(e),
    llm: (_p: Provider) => llm,
    now: () => Date.parse('2026-12-11T10:00:00.000Z'),
  });
  const post = (body: unknown) =>
    app.request('/api/ai/review', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.7' },
      body: JSON.stringify(body),
    });
  return { post, store, logs, calls: () => calls };
}

type Opinion = {
  status: string;
  opinion: { id: string; advice: Advice[]; questionsAsked: unknown[] };
};

describe('/api/ai/review', () => {
  it('returns 400 for a body without a project', async () => {
    expect((await setup().post({ mode: 'ask-allowed' })).status).toBe(400);
  });

  it('returns 400 for a body without a mode', async () => {
    expect((await setup().post({ project: bookstore })).status).toBe(400);
  });

  it('returns 403 for a model that is not enabled', async () => {
    const res = await setup(undefined, undefined, { AI_MODELS: 'haiku' }).post({
      project: bookstore,
      mode: 'advice-only',
      model: 'sonnet',
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'model_not_enabled', model: 'sonnet' });
  });

  it('returns questions in ask-allowed mode', async () => {
    const res = await setup(questionsReply).post({ project: handDrawn, mode: 'ask-allowed' });
    expect(await res.json()).toMatchObject({
      status: 'questions',
      questions: [{ topic: 'user-scale' }],
    });
  });

  it('returns a second opinion with server-set id, time, model and contentHash', async () => {
    const res = await setup().post({ project: bookstore, mode: 'advice-only', model: 'haiku' });
    const body = (await res.json()) as Opinion;
    expect(body.status).toBe('advice');
    expect(body.opinion).toMatchObject({
      model: 'haiku',
      contentHash: graphContentHash(bookstore),
      createdAt: '2026-12-11T10:00:00.000Z',
    });
    expect(body.opinion.id).toBeTruthy();
    expect(body.opinion.advice).toHaveLength(1);
    expect(body.opinion.advice.every((a: Advice) => a.status === 'open')).toBe(true);
  });

  it('copies the questions asked onto the opinion', async () => {
    const questionsAsked = questionsReply.questions;
    const res = await setup().post({
      project: bookstore,
      mode: 'advice-only',
      questionsAsked,
    });
    expect(((await res.json()) as Opinion).opinion.questionsAsked).toEqual(questionsAsked);
  });

  it('counts the spend and logs ai_review without content', async () => {
    const s = setup();
    const withSecret: Project = {
      ...bookstore,
      requirements: bookstore.requirements.map((r, i) => (i ? r : { ...r, text: SECRET })),
    };
    await s.post({ project: withSecret, mode: 'advice-only' });
    expect((await s.store.spend()).dayMicroUsd).toBeGreaterThan(0);
    const reviews = s.logs.filter((l) => l.event === 'ai_review');
    expect(reviews).toHaveLength(1);
    expect(reviews[0]).toMatchObject({ outcome: 'done', calls: 1 });
    expect(JSON.stringify(s.logs)).not.toContain(SECRET);
  });

  it('returns 413 payload_too_large for a body over 256 KB', async () => {
    const huge: Project = {
      ...bookstore,
      requirements: Array.from({ length: 60 }, (_, i) => ({
        id: `R${i + 1}`,
        text: 'x'.repeat(4900),
        type: 'functional' as const,
        status: 'confirmed' as const,
      })),
    };
    const res = await setup().post({ project: huge, mode: 'advice-only' });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'payload_too_large' });
  });

  it('returns 502 generation_failed on unparseable model output', async () => {
    const res = await setup(null, 'not json').post({ project: bookstore, mode: 'advice-only' });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'generation_failed' });
  });

  const outcomes = (s: ReturnType<typeof setup>) =>
    s.logs.filter((l) => l.event === 'ai_review').map((l) => l.outcome);
  const valid = { project: bookstore, mode: 'advice-only' };

  it('returns ai_unavailable once a daily or monthly spending limit is reached', async () => {
    for (const env of [
      { DAILY_BUDGET_MICRO_USD: '100' },
      { MONTHLY_BUDGET_MICRO_USD: '100' },
    ] as Record<string, string>[]) {
      const s = setup(undefined, undefined, env);
      await s.store.addSpend(100);
      const res = await s.post(valid);
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: 'ai_unavailable' });
      expect(s.calls()).toBe(0);
      expect(outcomes(s)).toEqual(['ai_unavailable']);
    }
  });

  it('returns setup_required without an API key', async () => {
    const s = setup(undefined, undefined, { ANTHROPIC_API_KEY: '' });
    const res = await s.post(valid);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'setup_required' });
    expect(s.calls()).toBe(0);
    expect(outcomes(s)).toEqual(['setup_required']);
  });

  it('returns setup_required when setup is not completed', async () => {
    const service = new SetupService({
      env: {},
      persistence: { read: () => ({}), write: () => undefined },
      setupCode: 'c',
      generateSalt: () => 'unused-salt-0123456789',
    });
    expect(service.status().configured).toBe(false);
    const s = setup(undefined, undefined, {}, service);
    const res = await s.post(valid);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'setup_required' });
    expect(s.calls()).toBe(0);
    expect(outcomes(s)).toEqual(['setup_required']);
  });

  it('returns setup_required when no enabled model has a key and none is requested', async () => {
    const s = setup(undefined, undefined, { AI_MODELS: 'gpt-luna', DEFAULT_MODEL: 'gpt-luna' });
    const res = await s.post(valid);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'setup_required' });
    expect(s.calls()).toBe(0);
    expect(outcomes(s)).toEqual(['setup_required']);
  });
});
