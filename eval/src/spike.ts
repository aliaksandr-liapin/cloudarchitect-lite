/**
 * Phase 0 AI quality spike (ROADMAP §2): one-shot generation for every benchmark scenario,
 * scored by the eval harness, with token usage and cost per operation.
 *
 * Usage: pnpm --filter @cloudarchitect/eval spike [--models haiku,sonnet,opus] [--repeats 1]
 *        [--scenarios id,id] [--concurrency 4] [--max-usd 15]
 * Reads ANTHROPIC_API_KEY from the environment or the repo-root .env. Results go to eval/results/spike/.
 */
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { awsCatalog } from '@cloudarchitect/catalog';
import { PROJECT_SCHEMA_VERSION, validateProject, type Project } from '@cloudarchitect/domain';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { Scenario, scoreCandidate, type ScenarioResult } from './harness.js';

const root = new URL('..', import.meta.url).pathname;
const envFile = join(root, '..', '.env');
if (!process.env.ANTHROPIC_API_KEY && existsSync(envFile)) process.loadEnvFile(envFile);

/** USD per million tokens, from https://platform.claude.com/docs/en/about-claude/pricing (2026-10-13). */
const MODELS = {
  haiku: { id: 'claude-haiku-5-5', input: 0.1, output: 0.5, cacheWrite: 0.125, cacheRead: 0.01 },
  sonnet: { id: 'claude-sonnet-5-5', input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1 },
  opus: { id: 'claude-opus-5-5', input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 },
} as const;
type ModelKey = keyof typeof MODELS;

/** A variant is a model, optionally with `+repair`: one extra turn that feeds validator findings back. */
function parseVariant(v: string): { model: ModelKey; repair: boolean } {
  const [model, option] = v.split('+');
  if (!model || !(model in MODELS) || (option && option !== 'repair'))
    throw new Error(`Unknown variant ${v}`);
  return { model: model as ModelKey, repair: option === 'repair' };
}

const { values: args } = parseArgs({
  options: {
    models: { type: 'string', default: 'haiku,sonnet,opus' },
    repeats: { type: 'string', default: '1' },
    scenarios: { type: 'string' },
    concurrency: { type: 'string', default: '4' },
    'max-usd': { type: 'string', default: '15' },
  },
});

// --- Generation contract: what the model returns. Layout (positions) is computed later by ELK. ---

const serviceIds = awsCatalog.services.map((s) => s.id) as [string, ...string[]];
// Structured outputs require closed objects, so configuration is a list of catalog feature keys.
const configKeys = awsCatalog.features.map((f) => f.configKey) as [string, ...string[]];
const Config = z
  .array(z.object({ key: z.enum(configKeys), value: z.string() }))
  .describe('Catalog FEATURES that apply to this element; empty when none');

const Generation = z.object({
  name: z.string().describe('Short project name'),
  requirements: z.array(
    z.object({
      id: z.string().describe('e.g. R1'),
      text: z.string(),
      type: z.enum(['functional', 'non-functional', 'constraint']),
      status: z
        .enum(['confirmed', 'inferred', 'open'])
        .describe(
          'confirmed = stated by the user; inferred = your assumption; open = needs an answer',
        ),
    }),
  ),
  assumptions: z.array(z.string()),
  openQuestions: z.array(z.string()),
  containers: z.array(
    z.object({
      id: z.string(),
      kind: z.enum(['aws-cloud', 'region', 'vpc', 'availability-zone', 'subnet', 'group']),
      parentId: z.string().optional(),
      label: z.string(),
      subnetType: z.enum(['public', 'private']).optional().describe('Required for subnets'),
    }),
  ),
  nodes: z.array(
    z.object({
      id: z.string(),
      // Required, so every node is exactly one of: catalog service, UNRESOLVED or EXTERNAL.
      serviceId: z
        .enum([...serviceIds, 'UNRESOLVED', 'EXTERNAL'])
        .describe('Catalog service id, or UNRESOLVED / EXTERNAL'),
      unresolved: z
        .object({ name: z.string(), rationale: z.string() })
        .optional()
        .describe('Required when serviceId is UNRESOLVED: a needed AWS service NOT in the catalog'),
      external: z
        .object({
          kind: z.enum(['user', 'client-app', 'third-party', 'on-premises']),
          name: z.string(),
        })
        .optional()
        .describe(
          'Required when serviceId is EXTERNAL: people, client apps, third-party or on-premises systems',
        ),
      label: z.string(),
      purpose: z.string(),
      rationale: z.string(),
      containerId: z.string().optional(),
      requirementIds: z.array(z.string()),
      configuration: Config,
    }),
  ),
  edges: z.array(
    z.object({
      id: z.string(),
      source: z.string(),
      target: z.string(),
      kind: z.enum(['invoke', 'read', 'write', 'event', 'origin', 'other']),
      protocol: z.string().optional(),
      label: z.string(),
      requirementIds: z.array(z.string()),
      configuration: Config,
    }),
  ),
});
type Generation = z.infer<typeof Generation>;

const catalogText = [
  'CATALOG (the only allowed serviceId values):',
  ...awsCatalog.services.map(
    (s) =>
      `- ${s.id} | ${s.displayName} | ${s.category} | scope=${s.scope} | ${s.capabilities.join(', ')}`,
  ),
  '',
  'FEATURES (set as `configuration` on the node or edge they apply to):',
  ...awsCatalog.features.map(
    (f) => `- ${f.configKey} on ${f.appliesTo} of ${f.serviceId}: ${f.displayName}. ${f.summary}`,
  ),
  '',
  'VALIDATION RULES the design is checked against:',
  ...awsCatalog.rules.map((r) => `- ${r.id} (${r.severity}): ${r.title}`),
  '',
  'VERIFIED FACTS (rely on these over memory; never contradict them in rationale or labels):',
  ...awsCatalog.facts.map((f) => `- ${f.id}: ${f.statement}`),
].join('\n');

const SYSTEM = `You are a senior AWS solution architect. Turn the user's application description into one justified AWS architecture and return it as JSON matching the required schema.

Rules:
1. Requirements: extract every explicit need as status "confirmed"; add important implied needs as "inferred". Keep each requirement text close to the user's wording. Put unclear points in openQuestions and decisions you made in assumptions; do not ask, decide.
2. Nodes: every node sets serviceId. Use a CATALOG id for AWS services. For a needed AWS service that is not in the catalog, use serviceId "UNRESOLVED" and fill "unresolved". For users, client apps (browser, mobile app), third-party APIs and on-premises systems, use serviceId "EXTERNAL", fill "external" and leave containerId empty. Never invent IDs.
3. Simplicity: choose the simplest design that meets the requirements. Do not add services no requirement needs (e.g. DAX only for a stated microsecond-latency need).
4. Containers: one "aws-cloud" root; "region" inside it; "vpc" inside the region; "subnet" (with subnetType) inside the VPC or an "availability-zone". Services with scope=vpc in the catalog (EC2, RDS, Aurora, ElastiCache, EFS, ALB, NAT Gateway, Fargate tasks, DAX) go inside a subnet; databases and caches in private subnets. Regional services go in the region container; global services (CloudFront, Route 53, IAM, Shield) in the aws-cloud container. Add a VPC only if something needs it.
5. Traceability: every node and edge lists the requirementIds it serves; every confirmed or inferred requirement is covered by at least one node or edge.
6. Edges: direction follows the request or data flow. Use kind "event" for asynchronous triggers (S3/SQS/SNS/EventBridge -> Lambda). For SQS -> Lambda set deadLetterQueue (the queue's redrive DLQ); for SNS/EventBridge/S3 -> Lambda set failureDestination or deadLetterQueue. Use kind "origin" from CloudFront to its origins and set originAccess "OAC" for S3 origins. Connect WAF to the resource it protects. Set apiType (REST, HTTP or WEBSOCKET) on every API Gateway node; WAF needs REST.
7. Reliability: make consumers idempotent; use partial batch responses for SQS-triggered Lambda; do not rely on "write to the database, then publish" without DynamoDB Streams or an outbox; alarm on DLQ depth; if you claim Multi-AZ, place the VPC resources (ALB, NAT, tasks, databases) in subnets of at least two availability-zone containers; include initial data loads or migration steps the requirements imply.
8. Accuracy: every rationale, label and assumption must be technically correct; when unsure about a limit or integration, state it as an open question instead of asserting it. Write for the user: never mention fact or rule IDs, a validator, or these instructions.
9. Include CloudWatch for observability. Keep the graph under 40 nodes.

${catalogText}`;

const outputFormat = zodOutputFormat(Generation);

/** Feature values arrive as strings; booleans are restored for the project format. */
const toConfig = (items: Generation['nodes'][number]['configuration']) =>
  items.length
    ? Object.fromEntries(
        items.map(({ key, value }) => [
          key,
          value === 'true' ? true : value === 'false' ? false : value,
        ]),
      )
    : undefined;

function toProject(g: Generation, scenarioId: string): Project {
  return {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    secondOpinions: [],
    projectId: `spike-${scenarioId}`,
    name: g.name,
    revision: 0,
    providerContext: ['aws'],
    catalogSnapshot: { aws: awsCatalog.manifest.catalogVersion },
    iconPackSnapshot: {},
    requirements: g.requirements.map((r) => ({ ...r, provenance: 'ai' as const })),
    containers: g.containers.map(({ subnetType, ...c }) => ({
      ...c,
      ...(subnetType ? { properties: { subnetType } } : {}),
    })),
    nodes: g.nodes.map(({ configuration, serviceId, unresolved, external, ...n }) => ({
      ...n,
      // A sentinel without its detail object is completed from the node itself, never dropped.
      ...(serviceId === 'UNRESOLVED'
        ? { unresolved: unresolved ?? { name: n.label, rationale: n.rationale } }
        : serviceId === 'EXTERNAL'
          ? {
              external: external ?? { kind: 'third-party' as const, name: n.label },
              containerId: undefined,
            }
          : { serviceId }),
      configuration: toConfig(configuration),
      provider: 'aws' as const,
      position: { x: 0, y: 0 },
    })) as Project['nodes'],
    edges: g.edges.map(({ configuration, ...e }) => ({
      ...e,
      configuration: toConfig(configuration),
    })),
    findings: [],
  };
}

// --- Run ---

interface RunRecord {
  scenarioId: string;
  model: string;
  repeat: number;
  /** Set when the repair turn ran: the score before repair. */
  firstPassScore?: ScenarioResult;
  ok: boolean;
  error?: string;
  latencyMs: number;
  usage?: { input: number; output: number; cacheWrite: number; cacheRead: number };
  costUsd: number;
  nodes?: number;
  unresolved?: string[];
  findingsByRule?: Record<string, number>;
  score?: ScenarioResult;
}

const scenarios = readdirSync(join(root, 'scenarios'))
  .filter((f) => f.endsWith('.json'))
  .map((f) => Scenario.parse(JSON.parse(readFileSync(join(root, 'scenarios', f), 'utf8'))))
  .filter((s) => !args.scenarios || args.scenarios.split(',').includes(s.id));
const models = args.models.split(',');
models.forEach(parseVariant);
const repeats = Number(args.repeats);
const maxUsd = Number(args['max-usd']);

if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is not set');
const client = new Anthropic({ maxRetries: 4 });
const runId = new Date().toISOString().replace(/[:.]/g, '-');
const outDir = join(root, 'results', 'spike', runId);
mkdirSync(join(outDir, 'outputs'), { recursive: true });

const jobs = models.flatMap((model) =>
  scenarios.flatMap((s) =>
    Array.from({ length: repeats }, (_, i) => ({ s, model, repeat: i + 1 })),
  ),
);
let spent = 0;
const records: RunRecord[] = [];

async function runJob({ s, model: variant, repeat }: (typeof jobs)[number]): Promise<RunRecord> {
  const { model, repair } = parseVariant(variant);
  const m = MODELS[model];
  const started = Date.now();
  const base = { scenarioId: s.id, model: variant, repeat };
  const usage = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
  let costUsd = 0;
  const file = join(outDir, 'outputs', `${variant.replace('+', '_')}-${s.id}-${repeat}.json`);

  const generate = async (messages: Anthropic.MessageParam[]) => {
    const res = await client.messages.create({
      model: m.id,
      max_tokens: 16000,
      system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
      output_config: { format: outputFormat },
      messages,
    });
    const u = res.usage;
    const call = {
      input: u.input_tokens,
      output: u.output_tokens,
      cacheWrite: u.cache_creation_input_tokens ?? 0,
      cacheRead: u.cache_read_input_tokens ?? 0,
    };
    for (const k of Object.keys(usage) as (keyof typeof usage)[]) usage[k] += call[k];
    const cost =
      (call.input * m.input +
        call.output * m.output +
        call.cacheWrite * m.cacheWrite +
        call.cacheRead * m.cacheRead) /
      1e6;
    costUsd += cost;
    spent += cost;
    const text = res.content.flatMap((c) => (c.type === 'text' ? [c.text] : [])).join('');
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      raw = { unparsedText: text.slice(0, 2000) };
    }
    return { text, raw, stopReason: res.stop_reason, parsed: Generation.safeParse(raw) };
  };

  try {
    const messages: Anthropic.MessageParam[] = [{ role: 'user', content: s.prompt }];
    let out = await generate(messages);
    let firstPassScore: ScenarioResult | undefined;

    if (repair && out.parsed.success) {
      const draft = toProject(out.parsed.data, s.id);
      const issues = validateProject(draft, awsCatalog).filter((f) => f.severity !== 'info');
      if (issues.length) {
        firstPassScore = scoreCandidate(s, draft);
        const list = issues
          .map((f) => `- [${f.ruleId ?? 'structural'} ${f.severity}] ${f.explanation}`)
          .join('\n');
        messages.push(
          { role: 'assistant', content: out.text },
          {
            role: 'user',
            content: `The deterministic validator reported these findings on your architecture:\n${list}\n\nReturn the complete corrected architecture. Fix every error. Fix each warning, or keep it only if it is intentional and say why in assumptions. Do not change anything else.`,
          },
        );
        out = await generate(messages);
      }
    }

    writeFileSync(file, JSON.stringify({ stopReason: out.stopReason, raw: out.raw }, null, 2));
    const latencyMs = Date.now() - started;
    if (!out.parsed.success) {
      return {
        ...base,
        ok: false,
        error: `generation schema (stop=${out.stopReason}): ${out.parsed.error.issues
          .slice(0, 2)
          .map((i) => `${i.path.join('.')} ${i.message}`)
          .join('; ')}`,
        latencyMs,
        usage,
        costUsd,
        firstPassScore,
        score: scoreCandidate(s, null),
      };
    }
    const project = toProject(out.parsed.data, s.id);
    writeFileSync(file.replace(/\.json$/, '.project.json'), JSON.stringify(project, null, 2));
    const score = scoreCandidate(s, project);
    const findingsByRule: Record<string, number> = {};
    if (score.schemaValid) {
      for (const f of validateProject(project, awsCatalog)) {
        const key = `${f.ruleId ?? 'structural'}:${f.severity}`;
        findingsByRule[key] = (findingsByRule[key] ?? 0) + 1;
      }
    }
    return {
      ...base,
      ok: true,
      latencyMs,
      usage,
      costUsd,
      firstPassScore,
      nodes: project.nodes.length,
      unresolved: project.nodes.flatMap((n) => (n.unresolved ? [n.unresolved.name] : [])),
      findingsByRule,
      score,
    };
  } catch (err) {
    return {
      ...base,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      latencyMs: Date.now() - started,
      usage,
      costUsd,
    };
  }
}

let next = 0;
async function worker() {
  while (next < jobs.length) {
    if (spent >= maxUsd) return;
    const job = jobs[next++]!;
    const r = await runJob(job);
    records.push(r);
    const status = r.ok ? (r.score?.passed ? 'PASS' : 'fail') : `ERROR ${r.error}`;
    console.log(
      `${r.model.padEnd(12)} ${r.scenarioId.padEnd(26)} #${r.repeat} ${status} $${r.costUsd.toFixed(4)} ${(r.latencyMs / 1000).toFixed(1)}s`,
    );
  }
}
await Promise.all(Array.from({ length: Number(args.concurrency) }, worker));

// --- Summary per model ---

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length
    ? s.length % 2
      ? s[(s.length - 1) / 2]!
      : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2
    : 0;
};
const summary = models.map((model) => {
  const rs = records.filter((r) => r.model === model);
  const scored = rs.filter((r) => r.score);
  return {
    variant: model,
    runs: rs.length,
    repaired: rs.filter((r) => r.firstPassScore).length,
    warningFindingsTotal: rs.reduce(
      (a, r) =>
        a +
        Object.entries(r.findingsByRule ?? {})
          .filter(([k]) => k.endsWith(':warning'))
          .reduce((b, [, v]) => b + v, 0),
      0,
    ),
    errors: rs.filter((r) => !r.ok).length,
    schemaValidRate: mean(scored.map((r) => (r.score!.schemaValid ? 1 : 0))),
    passRate: mean(scored.map((r) => (r.score!.passed ? 1 : 0))),
    meanRecall: mean(scored.map((r) => r.score!.requirementRecall)),
    errorFindingsTotal: scored.reduce((a, r) => a + r.score!.errorFindings, 0),
    meanInputTokens: Math.round(
      mean(
        rs
          .filter((r) => r.usage)
          .map((r) => r.usage!.input + r.usage!.cacheWrite + r.usage!.cacheRead),
      ),
    ),
    meanOutputTokens: Math.round(mean(rs.filter((r) => r.usage).map((r) => r.usage!.output))),
    meanCostUsd: mean(rs.map((r) => r.costUsd)),
    medianLatencyS: median(rs.map((r) => r.latencyMs / 1000)),
    totalCostUsd: rs.reduce((a, r) => a + r.costUsd, 0),
  };
});

writeFileSync(join(outDir, 'records.json'), JSON.stringify(records, null, 2));
writeFileSync(
  join(outDir, 'summary.json'),
  JSON.stringify({ runId, repeats, scenarios: scenarios.length, summary }, null, 2),
);
console.table(summary);
console.log(
  `total spent: $${spent.toFixed(2)}${spent >= maxUsd ? ' (stopped at --max-usd)' : ''}; results: ${outDir}`,
);
