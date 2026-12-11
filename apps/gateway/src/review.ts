import { awsCatalog } from '@cloudarchitect/catalog';
import {
  graphContentHash,
  modelOption,
  ReviewRequest,
  type ReviewResponse,
} from '@cloudarchitect/domain';
import { review } from '@cloudarchitect/generator';
import type { Hono } from 'hono';
import type { Env } from './app.js';
import { effectiveModels } from './config.js';
import {
  clientClosed,
  failure,
  invalid,
  Operation,
  precheck,
  setupRequired,
  type AiDeps,
} from './operation.js';

export function registerReviewRoutes(app: Hono<Env>, deps: AiDeps) {
  app.post('/api/ai/review', async (c) => {
    const op = new Operation(c, deps, 'ai_review');
    const parsed = ReviewRequest.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return invalid(c, op, parsed.error);
    const body = parsed.data;
    const stopped = setupRequired(deps, c, op);
    if (stopped) return stopped;
    const model = body.model ?? effectiveModels(deps.cfg()).defaultModel;
    if (!model) {
      op.finish('setup_required');
      return c.json({ error: 'setup_required' }, 503);
    }
    op.model = model;
    const checked = await precheck(deps, c, op, model);
    if ('stop' in checked) return checked.stop;

    // As in generation, the disconnect signal is not forwarded: a started call finishes and is counted.
    let result;
    try {
      result = await review(
        checked.llm,
        { project: body.project, mode: body.mode, skipped: body.skipped, catalog: awsCatalog },
        modelOption(model).model,
      );
    } catch (err) {
      return failure(c, op, err);
    }
    return op.keep(async () => {
      if (op.aborted) return clientClosed(c, op);
      op.finish('done');
      const usage = { costUsd: op.costMicroUsd / 1_000_000 };
      const res: ReviewResponse =
        result.kind === 'questions'
          ? { status: 'questions', questions: result.questions, usage }
          : {
              status: 'advice',
              opinion: {
                id: crypto.randomUUID(),
                createdAt: new Date(deps.now()).toISOString(),
                model,
                contentHash: graphContentHash(body.project),
                questionsAsked: body.questionsAsked,
                advice: result.advice,
              },
              resolvedAdviceIds: result.resolvedAdviceIds,
              usage,
            };
      return c.json(res);
    });
  });
}
