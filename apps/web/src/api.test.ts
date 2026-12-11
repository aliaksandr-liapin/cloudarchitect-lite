import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('api in demo mode', () => {
  it('never fetches', async () => {
    vi.stubEnv('VITE_DEMO', 'true');
    const spy = vi.fn();
    vi.stubGlobal('fetch', spy);
    vi.resetModules();
    const { api } = await import('./api');
    await expect(api.models()).rejects.toMatchObject({ status: 0, code: 'demo_mode' });
    await expect(api.setupStatus()).rejects.toMatchObject({ code: 'demo_mode' });
    await expect(api.icons()).rejects.toMatchObject({ code: 'demo_mode' });
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('api.review', () => {
  it('posts the review request and returns the parsed body', async () => {
    const body = { status: 'questions', questions: [], usage: { costUsd: 0 } };
    const spy = vi.fn().mockResolvedValue({ ok: true, json: async () => body });
    vi.stubGlobal('fetch', spy);
    vi.resetModules();
    const { api } = await import('./api');
    const input = { project: {}, mode: 'ask-allowed' } as never;
    await expect(api.review(input)).resolves.toEqual(body);
    expect(spy.mock.calls[0]![0]).toBe('/api/ai/review');
    expect(spy.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: JSON.stringify(input) });
  });

  it('maps server errors to ApiError', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue({ ok: false, status: 429, json: async () => ({ error: 'budget' }) }),
    );
    vi.resetModules();
    const { api } = await import('./api');
    await expect(api.review({} as never)).rejects.toMatchObject({ status: 429, code: 'budget' });
  });
});
