import { modelOption, type ModelChoice, type Provider } from '@cloudarchitect/domain';
import {
  callUsage,
  GenerationError,
  type CallUsage,
  type LlmClient,
} from '@cloudarchitect/generator';
import type { Context } from 'hono';
import type { UnofficialStatusCode } from 'hono/utils/http-status';
import type { z } from 'zod';
import type { Env } from './app.js';
import { providerKey, type Config } from './config.js';
import type { SetupService } from './setup.js';
import type { SpendStore } from './store.js';

export interface AiDeps {
  cfg: () => Config;
  setup?: SetupService;
  store: SpendStore;
  log: (event: Record<string, unknown>) => void;
  aiAvailable: () => Promise<boolean>;
  llm: (provider: Provider, apiKey: string) => LlmClient;
  now: () => number;
}

export type Ctx = Context<Env>;

/** The client went away before the next model call; no further calls start. */
export class ClientClosed extends Error {}

/**
 * Workers may cancel the handler when the client disconnects (and `request.signal` only fires with
 * the `enable_request_signal` flag); `waitUntil` keeps registered work running for up to 30 s
 * after that. Node has no execution context: the work simply runs to completion there.
 */
export function waitUntilOf(c: Ctx): ((p: Promise<unknown>) => void) | undefined {
  try {
    const ctx = c.executionCtx;
    return (p) => ctx.waitUntil(p);
  } catch {
    return undefined; // Hono throws when the runtime has no ExecutionContext.
  }
}

/** One log event per AI request: counts and cost only, never content (NFR-006). */
export class Operation {
  readonly calls: CallUsage[] = [];
  model: ModelChoice | null = null;
  private readonly waitUntil: ((p: Promise<unknown>) => void) | undefined;

  constructor(
    private readonly c: Ctx,
    private readonly deps: AiDeps,
    private readonly event: 'ai_generate' | 'ai_continue' | 'ai_review',
  ) {
    this.waitUntil = waitUntilOf(c);
  }

  get aborted() {
    return this.c.req.raw.signal.aborted;
  }

  /** Runs `work` so it completes even if the runtime cancels the handler after a disconnect. */
  keep<T>(work: () => Promise<T>): Promise<T> {
    const p = work();
    this.waitUntil?.(p.catch(() => undefined));
    return p;
  }

  /**
   * Wraps the provider client so every completed call is priced and added to the spend counters.
   * A call that started finishes and is counted; none starts once the client has gone away.
   */
  tracked(llm: LlmClient): LlmClient {
    return (req) => {
      if (this.aborted) return Promise.reject(new ClientClosed());
      return this.keep(async () => {
        const res = await llm(req);
        const usage = callUsage(req.model, res.usage);
        this.calls.push(usage);
        await this.deps.store.addSpend(usage.costMicroUsd);
        return res;
      });
    };
  }

  get costMicroUsd() {
    return this.calls.reduce((sum, u) => sum + u.costMicroUsd, 0);
  }

  finish(outcome: string) {
    this.deps.log({
      requestId: this.c.get('requestId'),
      event: this.event,
      model: this.model,
      calls: this.calls.length,
      inputTokens: this.calls.reduce(
        (sum, u) => sum + u.usage.input + u.usage.cacheWrite + u.usage.cacheRead,
        0,
      ),
      outputTokens: this.calls.reduce((sum, u) => sum + u.usage.output, 0),
      costMicroUsd: this.costMicroUsd,
      outcome,
    });
  }
}

export const invalid = (c: Ctx, op: Operation, error: z.ZodError) => {
  op.finish('invalid_request');
  return c.json(
    { error: 'invalid_request', issues: error.issues.map((i) => i.path.join('.')) },
    400,
  );
};

/**
 * Model, key and spending-limit checks shared by the AI routes. Returns a response to stop, or the
 * client for the model's provider, tracked so every call counts against the shared limits.
 */
export async function precheck(
  deps: AiDeps,
  c: Ctx,
  op: Operation,
  model: ModelChoice,
): Promise<{ stop: Response } | { llm: LlmClient; provider: Provider }> {
  const stop = (outcome: string, res: Response) => (op.finish(outcome), { stop: res });
  if (!deps.cfg().AI_MODELS.includes(model))
    return stop('model_not_enabled', c.json({ error: 'model_not_enabled', model }, 403));
  const provider = modelOption(model).provider;
  const key = providerKey(deps.cfg(), provider);
  if (!key) return stop('setup_required', c.json({ error: 'setup_required' }, 503));
  if (!(await deps.aiAvailable()))
    return stop('ai_unavailable', c.json({ error: 'ai_unavailable' }, 503));
  return { llm: op.tracked(deps.llm(provider, key)), provider };
}

export const setupRequired = (deps: AiDeps, c: Ctx, op: Operation) => {
  if (!deps.setup || deps.setup.status().configured) return null;
  op.finish('setup_required');
  return c.json({ error: 'setup_required' }, 503);
};

export const clientClosed = (c: Ctx, op: Operation) => {
  op.finish('aborted');
  return c.json({ error: 'client_closed' }, 499 as UnofficialStatusCode);
};

/** A failed model call returns an error; its spend is already counted by the tracked client. */
export const failure = (c: Ctx, op: Operation, err: unknown) => {
  if (err instanceof ClientClosed) return clientClosed(c, op);
  const error = err instanceof GenerationError ? 'generation_failed' : 'provider_error';
  op.finish(error);
  return c.json({ error }, 502);
};
