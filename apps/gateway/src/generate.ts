import { awsCatalog } from '@cloudarchitect/catalog';
import {
  ContinueRequest,
  DesignToggles,
  GenerateRequest,
  ModelChoice,
  Question,
  Requirement,
  type GenerateResponse,
  type Project,
} from '@cloudarchitect/domain';
import { extract, extractionModel, generateArchitecture } from '@cloudarchitect/generator';
import type { Hono } from 'hono';
import { z } from 'zod';
import type { Env } from './app.js';
import {
  clientClosed,
  failure,
  invalid,
  Operation,
  precheck as precheckOf,
  setupRequired as setupRequiredOf,
  type AiDeps,
  type Ctx,
} from './operation.js';
import { effectiveModels } from './config.js';
import {
  OPERATION_TTL_MS,
  OperationTokenError,
  signOperation,
  verifyOperation,
  type OperationState,
} from './operation-token.js';

/** Kept so existing imports of the generate dependencies keep working. */
export type GenerateDeps = AiDeps;

/** Fields of a verified token the route relies on; the token itself only shape-checks the binding fields. */
const TokenState = z.object({
  model: ModelChoice,
  toggles: DesignToggles,
  prompt: z.string().min(1),
  name: z.string(),
  requirements: z.array(Requirement),
  assumptions: z.array(z.string()),
  questions: z.array(Question),
});

/** Prefixes of the clarification and toggle requirements the generator adds itself. */
const RESERVED_ID = /^[CT]-/;

const ContinueBody = ContinueRequest.refine(
  (r) => !r.requirements?.some((q) => RESERVED_ID.test(q.id)),
  { message: 'Requirement ids starting with C- or T- are reserved', path: ['requirements'] },
);

/** Edited requirements win; one whose text differs from the token's, or whose id is new, is the user's. */
export function mergeRequirements(
  fromToken: Requirement[],
  edited: Requirement[] | undefined,
): Requirement[] {
  if (!edited) return fromToken;
  const byId = new Map(fromToken.map((r) => [r.id, r]));
  return edited.map((r) => {
    const original = byId.get(r.id);
    return original && original.text === r.text
      ? { ...r, provenance: original.provenance }
      : { ...r, provenance: 'user' as const };
  });
}

export function registerGenerateRoutes(app: Hono<Env>, deps: GenerateDeps) {
  const { cfg } = deps;
  const secret = () => `operation-token:${cfg().CLIENT_KEY_SALT}`;

  const precheck = (c: Ctx, op: Operation, model: ModelChoice) => precheckOf(deps, c, op, model);
  const setupRequired = (c: Ctx, op: Operation) => setupRequiredOf(deps, c, op);

  /** Delivers a schema-valid project, unless the client has gone away. */
  function deliver(c: Ctx, op: Operation, project: Project) {
    return op.keep(async () => {
      if (op.aborted) return clientClosed(c, op);
      op.finish('done');
      const body: GenerateResponse = {
        status: 'done',
        project,
        usage: { costUsd: op.costMicroUsd / 1_000_000 },
      };
      return c.json(body);
    });
  }

  app.post('/api/ai/generate', async (c) => {
    const op = new Operation(c, deps, 'ai_generate');
    const parsed = GenerateRequest.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return invalid(c, op, parsed.error);
    const body = parsed.data;
    const stopped = setupRequired(c, op);
    if (stopped) return stopped;
    // Without a requested model, the default; none when no enabled model has a provider key.
    const model = body.model ?? effectiveModels(cfg()).defaultModel;
    if (!model) {
      op.finish('setup_required');
      return c.json({ error: 'setup_required' }, 503);
    }
    op.model = model;
    const checked = await precheck(c, op, model);
    if ('stop' in checked) return checked.stop;
    if (body.catalogVersion !== awsCatalog.manifest.catalogVersion) {
      op.finish('catalog_mismatch');
      return c.json({ error: 'catalog_mismatch' }, 409);
    }

    // The client's disconnect signal is deliberately not forwarded: a started call finishes so it is
    // priced and counted, no new call starts after a disconnect, and `deliver` reports the client as closed.
    const { llm, provider } = checked;
    let project: Project;
    try {
      const extracted = await extract(
        llm,
        { prompt: body.prompt, toggles: body.toggles },
        extractionModel(provider),
      );
      if (extracted.questions.length || body.reviewRequirements) {
        const operationId = crypto.randomUUID();
        const state: OperationState = {
          operationId,
          clientKey: c.get('clientKey'),
          model,
          toggles: body.toggles,
          prompt: body.prompt,
          name: extracted.name,
          requirements: extracted.requirements,
          assumptions: extracted.assumptions,
          questions: extracted.questions,
          exp: deps.now() + OPERATION_TTL_MS,
        };
        const res: GenerateResponse = {
          status: 'questions',
          operationId,
          operationToken: await signOperation(state, secret()),
          requirements: extracted.requirements,
          assumptions: extracted.assumptions,
          questions: extracted.questions,
        };
        op.finish('questions');
        return c.json(res);
      }
      ({ project } = await generateArchitecture(llm, awsCatalog, {
        prompt: body.prompt,
        toggles: body.toggles,
        model,
        name: extracted.name,
        requirements: extracted.requirements,
        assumptions: extracted.assumptions,
        questions: [],
        answers: {},
        now: new Date(deps.now()),
      }));
    } catch (err) {
      return failure(c, op, err);
    }
    return deliver(c, op, project);
  });

  app.post('/api/ai/generate/continue', async (c) => {
    const op = new Operation(c, deps, 'ai_continue');
    const parsed = ContinueBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return invalid(c, op, parsed.error);
    const body = parsed.data;
    const stopped = setupRequired(c, op);
    if (stopped) return stopped;

    const rejectOperation = () => (
      op.finish('invalid_operation'),
      c.json({ error: 'invalid_operation' }, 400)
    );
    let verified: OperationState;
    try {
      verified = await verifyOperation(body.operationToken, secret(), deps.now());
    } catch (err) {
      if (!(err instanceof OperationTokenError)) throw err;
      if (err.code === 'invalid') return rejectOperation();
      op.finish('operation_expired');
      return c.json({ error: 'operation_expired' }, 410);
    }
    if (verified.clientKey !== c.get('clientKey') || verified.operationId !== body.operationId)
      return rejectOperation();
    const state = TokenState.safeParse(verified);
    if (!state.success) return rejectOperation();
    const { model, toggles, prompt, name, assumptions, questions } = state.data;
    op.model = model;
    const checked = await precheck(c, op, model);
    if ('stop' in checked) return checked.stop;

    const { llm } = checked;
    let project: Project;
    try {
      ({ project } = await generateArchitecture(llm, awsCatalog, {
        prompt,
        toggles,
        model,
        name,
        requirements: mergeRequirements(state.data.requirements, body.requirements),
        assumptions,
        questions,
        answers: body.answers,
        now: new Date(deps.now()),
      }));
    } catch (err) {
      return failure(c, op, err);
    }
    return deliver(c, op, project);
  });
}
