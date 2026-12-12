import { awsCatalog, samples } from '@cloudarchitect/catalog';
import {
  basisHash,
  migrateProject,
  PROJECT_SCHEMA_VERSION,
  type Advice,
  type Project,
} from '@cloudarchitect/domain';
import { describe, expect, it } from 'vitest';
import { geminiSchema } from './google.js';
import { GenerationError, jsonOutputFormat, type LlmClient, type LlmRequest } from './llm.js';
import { strictSchema, type JsonSchema } from './openai.js';
import {
  evidencePool,
  review,
  reviewSchema,
  validateAdvice,
  type RawAdvice,
  type ReviewInput,
} from './review.js';

const MODEL = 'claude-sonnet-5-5';
const usage = { input: 3000, output: 900, cacheWrite: 0, cacheRead: 0 };

function fakeLlm(body: unknown, text?: string) {
  const requests: LlmRequest[] = [];
  const llm: LlmClient = async (req) => {
    requests.push(req);
    return { text: text ?? JSON.stringify(body), usage, stopReason: 'end_turn' };
  };
  return Object.assign(llm, { requests });
}

const bookstore = migrateProject(samples.myblog);

function distinctServiceIds(p: Project): string[] {
  return [...new Set(p.nodes.flatMap((n) => (n.serviceId ? [n.serviceId] : [])))];
}

const earlier = (id: string, status: Advice['status']): Advice => ({
  id,
  area: 'cost',
  title: `Earlier ${id}`,
  noticed: 'n',
  whyHere: 'w',
  action: 'a',
  requirementIds: ['R1'],
  nodeIds: [],
  edgeIds: [],
  containerIds: [],
  factIds: [],
  docUrls: [],
  status,
  basisHash: 'h',
});

/** A small hand-drawn diagram: API Gateway → Lambda → DynamoDB inside one VPC-less group. */
const project: Project = {
  schemaVersion: PROJECT_SCHEMA_VERSION,
  projectId: 'p1',
  name: 'Orders',
  revision: 1,
  providerContext: ['aws'],
  catalogSnapshot: { aws: awsCatalog.manifest.catalogVersion },
  iconPackSnapshot: {},
  requirements: [
    { id: 'R1', text: 'Take about 50 orders a day', type: 'functional', status: 'confirmed' },
  ],
  containers: [
    {
      id: 'c1',
      kind: 'group',
      label: 'Backend',
      position: { x: 1, y: 2 },
      size: { width: 9, height: 9 },
    },
  ],
  nodes: [
    {
      id: 'n1',
      provider: 'aws',
      serviceId: 'aws.apigateway',
      label: 'API',
      requirementIds: [],
      position: { x: 10, y: 20 },
    },
    {
      id: 'n2',
      provider: 'aws',
      serviceId: 'aws.lambda',
      label: 'Orders fn',
      requirementIds: ['R1'],
      containerId: 'c1',
      position: { x: 30, y: 40 },
    },
    {
      id: 'n3',
      provider: 'aws',
      serviceId: 'aws.dynamodb',
      label: 'Orders table',
      requirementIds: [],
      position: { x: 50, y: 60 },
    },
  ],
  edges: [
    { id: 'e1', source: 'n1', target: 'n2', kind: 'invoke', requirementIds: [] },
    { id: 'e2', source: 'n2', target: 'n3', kind: 'write', requirementIds: [] },
  ],
  findings: [
    {
      id: 'f1',
      class: 'rule',
      ruleId: 'VR-099',
      severity: 'warning',
      nodeIds: ['n2'],
      edgeIds: [],
      containerIds: [],
      requirementIds: [],
      explanation: 'Lambda has no dead-letter queue',
      evidence: [],
      producerVersion: 'test',
    },
  ],
  secondOpinions: [
    {
      id: 'o1',
      createdAt: '2026-12-01T10:00:00.000Z',
      model: 'haiku',
      contentHash: 'x',
      questionsAsked: [],
      advice: [
        earlier('a-open', 'open'),
        { ...earlier('a-dismissed', 'dismissed'), statusNote: 'Budget approved' },
      ],
    },
  ],
};

const pool = evidencePool(project, awsCatalog);

const raw: RawAdvice = {
  area: 'cost',
  title: 'On-demand capacity fits 50 orders a day',
  noticed: 'The orders table is the only store.',
  whyHere: 'At about 50 orders a day, provisioned capacity would sit idle.',
  action: 'Use on-demand capacity mode.',
  requirementIds: [],
  nodeIds: [],
  edgeIds: [],
  containerIds: [],
  factRefs: [],
  docRefs: [],
};

function validate(items: RawAdvice[]) {
  let n = 0;
  return validateAdvice(items, project, pool, () => `adv-${++n}`);
}

const q = (topic: string) => ({ topic, text: `About ${topic}?`, suggestions: ['a', 'b'] });
const input: ReviewInput = { project, mode: 'ask-allowed', skipped: [], catalog: awsCatalog };

describe('evidencePool', () => {
  it('builds the pool from the services in the diagram', () => {
    const p = evidencePool(bookstore, awsCatalog);
    expect(p.docs.map((d) => d.serviceId).sort()).toEqual(distinctServiceIds(bookstore).sort());
    expect(p.docs.map((d) => d.ref)).toEqual(p.docs.map((_, i) => `D${i + 1}`));
    expect(p.facts.length).toBeGreaterThan(0);
    expect(p.facts.every((f) => /^FACT-\d{3}$/.test(f.id))).toBe(true);
    expect(p.facts.map((f) => f.ref)).toEqual(p.facts.map((_, i) => `F${i + 1}`));
    const services = new Set(distinctServiceIds(bookstore));
    for (const f of p.facts) {
      const fact = awsCatalog.facts.find((x) => x.id === f.id)!;
      expect(fact.serviceIds.some((s) => services.has(s))).toBe(true);
    }
  });

  it('leaves out facts about services that are not in the diagram', () => {
    const services = new Set(distinctServiceIds(project));
    const outside = awsCatalog.facts.filter((f) => !f.serviceIds.some((s) => services.has(s)));
    expect(outside.length).toBeGreaterThan(0);
    expect(pool.facts.map((f) => f.id)).not.toContain(outside[0]!.id);
  });
});

describe('validateAdvice', () => {
  it('keeps advice that cites a requirement', () => {
    expect(validate([{ ...raw, requirementIds: ['R1'] }])).toHaveLength(1);
  });

  it('keeps advice that cites a fact, stored by its FACT id', () => {
    const [a] = validate([{ ...raw, factRefs: ['F1'] }]);
    expect(a?.factIds).toEqual([pool.facts[0]!.id]);
  });

  it('drops advice that cites only diagram elements and docs', () => {
    expect(
      validate([{ ...raw, nodeIds: ['n1'], docRefs: ['D1'], requirementIds: [], factRefs: [] }]),
    ).toEqual([]);
  });

  it('removes unknown ids before deciding', () => {
    expect(validate([{ ...raw, requirementIds: ['nope'] }])).toEqual([]);
    expect(validate([{ ...raw, factRefs: ['F999', 'FACT-001'] }])).toEqual([]);
    const [a] = validate([
      { ...raw, requirementIds: ['R1', 'R9'], nodeIds: ['n2', 'zz'], edgeIds: ['e1', 'e9'] },
    ]);
    expect(a).toMatchObject({ requirementIds: ['R1'], nodeIds: ['n2'], edgeIds: ['e1'] });
  });

  it('maps refs to pool urls and strips links from text', () => {
    const [a] = validate([
      {
        ...raw,
        requirementIds: ['R1'],
        docRefs: ['D1'],
        title: 'Read www.evil.example first',
        action: 'See https://evil.example/path?x=1 now',
      },
    ]);
    expect(a!.docUrls).toEqual([pool.docs[0]!.url]);
    expect(a!.action).toBe('See now');
    expect(a!.title).not.toMatch(/www\.|https?:/);
  });

  it('drops advice whose text is empty once links are stripped, or whose area is unknown', () => {
    expect(validate([{ ...raw, requirementIds: ['R1'], action: 'https://x.example' }])).toEqual([]);
    expect(validate([{ ...raw, requirementIds: ['R1'], area: 'style' }])).toEqual([]);
  });

  it('truncates text to the advice field limits', () => {
    const [a] = validate([
      { ...raw, requirementIds: ['R1'], title: 't'.repeat(300), whyHere: 'w'.repeat(900) },
    ]);
    expect(a!.title).toHaveLength(120);
    expect(a!.whyHere).toHaveLength(500);
  });

  it('caps advice at 10 and stamps id, open status and basisHash', () => {
    const items = Array.from({ length: 12 }, (_, i) => ({
      ...raw,
      title: `Advice ${i}`,
      requirementIds: ['R1'],
      nodeIds: ['n2'],
    }));
    const out = validate(items);
    expect(out).toHaveLength(10);
    expect(out.map((a) => a.id)).toEqual(out.map((_, i) => `adv-${i + 1}`));
    expect(out.every((a) => a.status === 'open')).toBe(true);
    expect(out[0]!.basisHash).toBe(
      basisHash(project, {
        requirementIds: ['R1'],
        nodeIds: ['n2'],
        edgeIds: [],
        containerIds: [],
      }),
    );
  });
});

describe('review', () => {
  it('returns questions in ask-allowed mode, at most 3, only ReviewTopic values', async () => {
    const llm = fakeLlm({
      kind: 'questions',
      questions: [
        q('bogus'),
        q('traffic-pattern'),
        q('traffic-pattern'),
        q('cost-sensitivity'),
        q('user-scale'),
        q('team-operations'),
      ],
      advice: [],
      resolvedAdviceIds: [],
    });
    const r = await review(llm, input, MODEL);
    expect(r.kind).toBe('questions');
    if (r.kind !== 'questions') return;
    expect(r.questions.map((x) => x.topic)).toEqual([
      'traffic-pattern',
      'cost-sensitivity',
      'user-scale',
    ]);
    expect(r.usage).toHaveLength(1);
  });

  it('throws schema_invalid when the model asks but no question survives validation', async () => {
    const llm = fakeLlm({
      kind: 'questions',
      questions: [q('bogus')],
      advice: [],
      resolvedAdviceIds: [],
    });
    const err = await review(llm, input, MODEL).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GenerationError);
    expect((err as GenerationError).usage).toHaveLength(1);
  });

  it('returns validated advice in ask-allowed mode when the model gives advice', async () => {
    const llm = fakeLlm({
      kind: 'advice',
      questions: [],
      advice: [{ ...raw, requirementIds: ['R1'] }, raw],
      resolvedAdviceIds: [],
    });
    const r = await review(llm, input, MODEL);
    expect(r.kind).toBe('advice');
    if (r.kind !== 'advice') return;
    expect(r.advice).toHaveLength(1);
    expect(r.advice[0]!.id).toBeTruthy();
  });

  it('ignores questions in advice-only mode', async () => {
    const llm = fakeLlm({
      kind: 'questions',
      questions: [q('user-scale')],
      advice: [],
      resolvedAdviceIds: [],
    });
    const r = await review(llm, { ...input, mode: 'advice-only' }, MODEL);
    expect(r.kind).toBe('advice');
  });

  it('keeps only resolvedAdviceIds that exist and are open', async () => {
    const llm = fakeLlm({
      kind: 'advice',
      advice: [],
      resolvedAdviceIds: ['a-open', 'a-dismissed', 'x', 'a-open'],
    });
    const r = await review(llm, { ...input, mode: 'advice-only' }, MODEL);
    expect(r.kind === 'advice' && r.resolvedAdviceIds).toEqual(['a-open']);
  });

  it('tells the model what earlier advice points at, with facts by ref only', async () => {
    const factId = pool.facts[0]!.id;
    const cited: Project = {
      ...project,
      secondOpinions: [
        {
          ...project.secondOpinions[0]!,
          advice: [
            { ...earlier('a-open', 'open'), nodeIds: ['n2'], factIds: [factId, 'FACT-gone'] },
          ],
        },
      ],
    };
    const llm = fakeLlm({ kind: 'advice', advice: [], resolvedAdviceIds: [] });
    await review(llm, { ...input, project: cited, mode: 'advice-only' }, MODEL);
    const body = JSON.parse(llm.requests[0]!.messages[0]!.content);
    expect(body.earlierAdvice[0]).toMatchObject({
      nodeIds: ['n2'],
      edgeIds: [],
      containerIds: [],
      facts: ['F1'],
    });
    expect(llm.requests[0]!.messages[0]!.content).not.toMatch(/FACT-/);
  });

  it('throws schema_invalid with the usage on unparseable output', async () => {
    const err = await review(fakeLlm(null, 'not json'), input, MODEL).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GenerationError);
    expect((err as GenerationError).usage).toHaveLength(1);
  });

  it('sends the project without layout, with checks, earlier advice and evidence refs', async () => {
    const llm = fakeLlm({ kind: 'advice', advice: [], resolvedAdviceIds: [] });
    await review(llm, { ...input, mode: 'advice-only' }, MODEL);
    const req = llm.requests[0]!;
    expect(req.effort).toBe('medium');
    expect(req.maxTokens).toBe(32000);
    const body = JSON.parse(req.messages[0]!.content);
    expect(Object.keys(body).sort()).toEqual(
      ['checks', 'diagram', 'earlierAdvice', 'evidence', 'requirements', 'skippedTopics'].sort(),
    );
    expect(JSON.stringify(body.diagram)).not.toMatch(/"position"|"size"/);
    expect(body.diagram.nodes[1]).toMatchObject({ id: 'n2', serviceId: 'aws.lambda' });
    expect(body.checks[0]).toMatchObject({ ruleId: 'VR-099', nodeIds: ['n2'] });
    expect(body.earlierAdvice.map((a: { id: string }) => a.id)).toEqual(['a-open', 'a-dismissed']);
    expect(body.earlierAdvice[1]).toMatchObject({
      status: 'dismissed',
      statusNote: 'Budget approved',
    });
    expect(body.evidence.facts[0]).toEqual({
      ref: 'F1',
      statement: pool.facts[0]!.statement,
    });
    // URLs never reach the model, so it has none to copy.
    expect(req.messages[0]!.content).not.toMatch(/https?:/);
  });

  it('sends skipped topics so the model can say what it could not judge', async () => {
    const llm = fakeLlm({ kind: 'advice', advice: [], resolvedAdviceIds: [] });
    await review(llm, { ...input, mode: 'advice-only', skipped: ['cost-sensitivity'] }, MODEL);
    expect(JSON.parse(llm.requests[0]!.messages[0]!.content).skippedTopics).toEqual([
      'cost-sensitivity',
    ]);
  });

  it('tells the model whether it may ask, and uses the matching schema', async () => {
    const ask = fakeLlm({ kind: 'advice', questions: [], advice: [], resolvedAdviceIds: [] });
    await review(ask, input, MODEL);
    const only = fakeLlm({ kind: 'advice', advice: [], resolvedAdviceIds: [] });
    await review(only, { ...input, mode: 'advice-only' }, MODEL);
    const props = (r: LlmRequest) =>
      Object.keys(((r.format as { schema: JsonSchema }).schema.properties ?? {}) as object);
    expect(props(ask.requests[0]!)).toContain('questions');
    expect(props(only.requests[0]!)).not.toContain('questions');
    expect(ask.requests[0]!.system).not.toBe(only.requests[0]!.system);
  });
});

describe('review call settings and zero requirements', () => {
  const advice = { kind: 'advice', questions: [], advice: [], resolvedAdviceIds: [] };
  const q = {
    kind: 'questions',
    questions: [{ topic: 'traffic-pattern', text: 'How busy?', suggestions: ['Low', 'High'] }],
    advice: [],
    resolvedAdviceIds: [],
  };
  const noReqs: Project = { ...project, requirements: [] };
  const kinds = (r: LlmRequest) =>
    (
      (r.format as { schema: JsonSchema }).schema.properties as {
        kind: { enum: string[] };
      }
    ).kind.enum;

  it('sends a questions-only schema when ask-allowed and no requirements', async () => {
    const llm = fakeLlm(q);
    const r = await review(llm, { ...input, project: noReqs }, MODEL);
    expect(kinds(llm.requests[0]!)).toEqual(['questions']);
    expect(llm.requests[0]!.system).toContain('no stated requirements');
    expect(r.kind).toBe('questions');
  });

  it('throws schema_invalid when every question fails validation without requirements', async () => {
    const bad = { ...q, questions: [{ topic: 'nonsense', text: 'x', suggestions: [] }] };
    await expect(review(fakeLlm(bad), { ...input, project: noReqs }, MODEL)).rejects.toMatchObject({
      code: 'schema_invalid',
    });
  });

  it('ends in schema_invalid when the model answers advice with no requirements', async () => {
    await expect(
      review(fakeLlm(advice), { ...input, project: noReqs }, MODEL),
    ).rejects.toMatchObject({ code: 'schema_invalid' });
  });

  it('keeps both kinds allowed with one requirement', async () => {
    const llm = fakeLlm(advice);
    const r = await review(llm, input, MODEL);
    expect(kinds(llm.requests[0]!)).toEqual(['questions', 'advice']);
    expect(llm.requests[0]!.system).not.toContain('no stated requirements');
    expect(r.kind).toBe('advice');
  });

  it('leaves advice-only unchanged with no requirements', async () => {
    const llm = fakeLlm(advice);
    const r = await review(llm, { ...input, mode: 'advice-only', project: noReqs }, MODEL);
    expect(kinds(llm.requests[0]!)).toEqual(['advice']);
    expect(r.kind).toBe('advice');
  });
});

describe('reviewSchema', () => {
  it('uses no array, string or number limits (Anthropic structured output)', () => {
    const banned = ['minItems', 'maxItems', 'minLength', 'maxLength', 'minimum', 'maximum'];
    const walk = (node: unknown, found: string[]): string[] => {
      if (Array.isArray(node)) node.forEach((n) => walk(n, found));
      else if (node && typeof node === 'object') {
        for (const [k, v] of Object.entries(node)) {
          if (banned.includes(k)) found.push(k);
          walk(v, found);
        }
      }
      return found;
    };
    for (const mode of ['ask-allowed', 'advice-only'] as const) {
      for (const mustAsk of [false, true]) {
        const json = jsonOutputFormat(reviewSchema(mode, mustAsk)).schema;
        expect(walk(json, [])).toEqual([]);
      }
    }
  });

  it('produces schemas OpenAI strict mode and Gemini accept', () => {
    for (const mode of ['ask-allowed', 'advice-only'] as const) {
      const json = jsonOutputFormat(reviewSchema(mode)).schema as JsonSchema;
      const strict = strictSchema(json);
      expect(strict.additionalProperties).toBe(false);
      expect(strict.required).toEqual(Object.keys(strict.properties as object));
      expect(JSON.stringify(strict)).not.toMatch(/"(anyOf|oneOf)"/);
      expect(() => geminiSchema(json)).not.toThrow();
      expect(JSON.stringify(geminiSchema(json))).not.toMatch(/\$ref|\$defs/);
    }
  });

  it('produces a questions-only schema OpenAI strict mode and Gemini accept', () => {
    const json = jsonOutputFormat(reviewSchema('ask-allowed', true)).schema as JsonSchema;
    const strict = strictSchema(json);
    expect(strict.required).toEqual(Object.keys(strict.properties as object));
    expect(Object.keys(strict.properties as object)).toEqual(['kind', 'questions']);
    expect(() => geminiSchema(json)).not.toThrow();
    expect(JSON.stringify(geminiSchema(json))).not.toMatch(/\$ref|\$defs/);
  });

  it('fixes kind to advice in advice-only mode', () => {
    const s = reviewSchema('advice-only');
    expect(s.safeParse({ kind: 'questions', advice: [], resolvedAdviceIds: [] }).success).toBe(
      false,
    );
    expect(s.safeParse({ kind: 'advice', advice: [], resolvedAdviceIds: [] }).success).toBe(true);
  });
});
