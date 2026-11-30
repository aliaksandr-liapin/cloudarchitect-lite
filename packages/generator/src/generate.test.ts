import { awsCatalog } from '@cloudarchitect/catalog';
import {
  EDITOR_ONLY_RULES,
  graphContentHash,
  validateProject,
  YOU_DECIDE,
  type Finding,
  type Requirement,
} from '@cloudarchitect/domain';
import { describe, expect, it } from 'vitest';
import {
  buildRequirements,
  draftArchitecture,
  generateArchitecture,
  leadFindings,
  prioritizedRepairMessage,
  repairDraft,
  repairDraftFresh,
  repairFindings,
  repairMessageFor,
  type GenerateInput,
} from './generate.js';
import { GenerationError, type LlmClient, type LlmRequest } from './llm.js';

const usage = { input: 2000, output: 800, cacheWrite: 0, cacheRead: 0 };
const given: Requirement[] = [
  { id: 'R1', text: 'Process orders asynchronously', type: 'functional', status: 'confirmed' },
];

/** A queue-triggered Lambda; `dlq` decides whether VR-004 fires. */
function graph(dlq: boolean) {
  return {
    name: 'Orders',
    inferredRequirements: [
      { id: 'I1', text: 'Observe the pipeline', type: 'non-functional' },
      // Not an I-id: renamed to the first free I<n>.
      { id: 'R9', text: 'Retry failed orders', type: 'non-functional' },
    ],
    assumptions: ['Single region'],
    containers: [
      { id: 'cloud', kind: 'aws-cloud', label: 'AWS' },
      { id: 'region', kind: 'region', parentId: 'cloud', label: 'eu-west-1' },
    ],
    nodes: [
      node('queue', 'aws.sqs', ['R1', 'R9']),
      node('fn', 'aws.lambda', ['R1']),
      node('logs', 'aws.cloudwatch', ['I1']),
    ],
    edges: [
      {
        id: 'e1',
        source: 'queue',
        target: 'fn',
        kind: 'event',
        label: 'orders',
        requirementIds: ['R1'],
        configuration: dlq
          ? [{ key: 'deadLetterQueue', value: 'orders-dlq' }]
          : [{ key: 'deadLetterQueue', value: 'none' }],
      },
      {
        id: 'e2',
        source: 'fn',
        target: 'logs',
        kind: 'write',
        label: 'logs',
        requirementIds: ['I1'],
        configuration: [],
      },
    ],
  };
}

/**
 * `graph(dlq)` plus a VPC with two zones, an ALB (in one zone, or a second one in the other zone)
 * and a table without encryption at rest (VR-008, info).
 */
function albGraph(dlq: boolean, twoZones: boolean) {
  const g = graph(dlq);
  return {
    ...g,
    containers: [
      ...g.containers,
      { id: 'vpc', kind: 'vpc', parentId: 'region', label: 'VPC' },
      { id: 'az1', kind: 'availability-zone', parentId: 'vpc', label: 'AZ a' },
      { id: 'az2', kind: 'availability-zone', parentId: 'vpc', label: 'AZ b' },
    ],
    nodes: [
      ...g.nodes,
      { ...node('alb', 'aws.alb', ['R1']), containerId: 'az1' },
      ...(twoZones ? [{ ...node('alb2', 'aws.alb', ['R1']), containerId: 'az2' }] : []),
      node('table', 'aws.dynamodb', ['R1']),
    ],
  };
}

function node(id: string, serviceId: string, requirementIds: string[]) {
  return {
    id,
    serviceId,
    label: id,
    purpose: `The ${id}`,
    rationale: `Needed for ${id}`,
    containerId: 'region',
    requirementIds,
    configuration: [],
  };
}

function fake(...bodies: unknown[]) {
  const requests: LlmRequest[] = [];
  const llm: LlmClient = async (req) => {
    const body = bodies[Math.min(requests.length, bodies.length - 1)];
    requests.push(req);
    return {
      text: typeof body === 'string' ? body : JSON.stringify(body),
      usage,
      stopReason: 'end_turn',
    };
  };
  return { llm, requests };
}

const input = (over: Partial<GenerateInput> = {}): GenerateInput => ({
  prompt: 'An order pipeline',
  toggles: {},
  model: 'haiku',
  name: 'Orders',
  requirements: given,
  assumptions: ['EU users'],
  questions: [],
  answers: {},
  now: new Date('2026-10-18T10:00:00.000Z'),
  ...over,
});

describe('buildRequirements', () => {
  it('maps answers, you-decide and toggles', () => {
    const q = (topic: 'auth-methods' | 'notifications' | 'user-scale') => ({
      topic,
      text: `What about ${topic}?`,
      suggestions: ['a', 'b'],
    });
    const reqs = buildRequirements({
      requirements: given,
      questions: [q('auth-methods'), q('notifications'), q('user-scale')],
      answers: { 'auth-methods': 'Email and Google', 'user-scale': YOU_DECIDE },
      toggles: { backups: true },
    });
    expect(reqs.map((r) => r.id)).toEqual([
      'R1',
      'C-auth-methods',
      'C-notifications',
      'C-user-scale',
      'T-backups',
    ]);
    expect(reqs.slice(1).map((r) => r.status)).toEqual([
      'confirmed',
      'inferred',
      'inferred',
      'confirmed',
    ]);
    expect(reqs[1]).toEqual({
      id: 'C-auth-methods',
      text: 'What about auth-methods? Email and Google',
      type: 'functional',
      status: 'confirmed',
      provenance: 'clarification',
    });
    expect(reqs[2]?.text).toBe('What about notifications? (decided by the architect)');
    expect(reqs[3]?.text).toBe('What about user-scale? (decided by the architect)');
  });
});

describe('generateArchitecture', () => {
  it('runs one repair turn for Haiku when warnings exist', async () => {
    const { llm, requests } = fake(graph(false), graph(true));
    const r = await generateArchitecture(llm, awsCatalog, input());
    expect(requests).toHaveLength(2);
    expect(requests[0]?.model).toBe('claude-haiku-5-5');
    expect(requests.map((q) => [q.maxTokens, q.effort])).toEqual([
      [32000, 'low'],
      [32000, 'low'],
    ]);
    expect(requests[1]?.messages).toHaveLength(3);
    expect(requests[1]?.messages[2]?.content).toContain('VR-004');
    expect(requests[1]?.system).toBe(requests[0]?.system);
    expect(r.usage).toHaveLength(2);
    const { validateProject } = await import('@cloudarchitect/domain');
    expect(validateProject(r.project, awsCatalog).map((f) => f.ruleId)).not.toContain('VR-004');
  });

  it('reports the first draft findings and the repair turns used', async () => {
    const repaired = await generateArchitecture(
      fake(graph(false), graph(true)).llm,
      awsCatalog,
      input(),
    );
    expect(repaired.repairTurnsUsed).toBe(1);
    expect(repaired.firstDraftFindings.map((f) => f.ruleId)).toContain('VR-004');

    const clean = await generateArchitecture(fake(graph(true)).llm, awsCatalog, input());
    expect(clean.repairTurnsUsed).toBe(0);
    expect(clean.firstDraftFindings.map((f) => f.ruleId)).not.toContain('VR-004');
  });

  it('names the offending node ids and the remediation in the repair turn', async () => {
    // Trimmed from Haiku product-search-cost #1: the database came back without containerId,
    // and a repair turn that named only the label ("... must run inside a VPC") did not fix it.
    const placed = (containerId: string | null) => {
      const g = graph(true);
      g.containers.push(
        { id: 'c-vpc', kind: 'vpc', parentId: 'region', label: 'VPC' },
        { id: 'c-priv-a', kind: 'subnet', parentId: 'c-vpc', label: 'Private A' },
      );
      return {
        ...g,
        nodes: [
          ...g.nodes,
          { ...node('n-rds', 'aws.rds', ['R1']), label: 'Product database', containerId },
        ],
      };
    };
    const { llm, requests } = fake(placed(null), placed('c-priv-a'));
    const r = await generateArchitecture(llm, awsCatalog, input());
    const repair = requests[1]?.messages[2]?.content ?? '';
    expect(repair).toContain('- [VR-009 error] Product database must run inside a VPC.');
    expect(repair).toContain('Fix: Move the node into a subnet of a VPC container.');
    expect(repair).toContain('(nodes: n-rds)');
    expect(r.project.nodes.find((n) => n.id === 'n-rds')?.containerId).toBe('c-priv-a');
  });

  it('does not repair for Sonnet', async () => {
    const { llm, requests } = fake(graph(false), graph(true));
    const r = await generateArchitecture(llm, awsCatalog, input({ model: 'sonnet' }));
    expect(requests).toHaveLength(1);
    expect(requests[0]?.model).toBe('claude-sonnet-5-5');
    expect(r.usage[0]?.model).toBe('claude-sonnet-5-5');
    // "none" is dropped, never treated as a configured feature.
    expect(r.project.edges[0]?.configuration).toBeUndefined();
  });

  it('lists the fixed requirements in the user message', async () => {
    const { llm, requests } = fake(graph(true));
    await generateArchitecture(llm, awsCatalog, input({ toggles: { backups: true } }));
    const msg = requests[0]?.messages[0]?.content ?? '';
    expect(msg).toContain('An order pipeline');
    expect(msg).toContain('R1: Process orders asynchronously');
    expect(msg).toContain('T-backups: ');
    expect(requests[0]?.system).not.toContain('T-backups:');
  });

  it('generated project carries generation metadata and a content hash equal to graphContentHash(project)', async () => {
    const { llm } = fake(graph(true));
    const { project } = await generateArchitecture(
      llm,
      awsCatalog,
      input({ toggles: { backups: true } }),
    );
    expect(project.projectId).toBe('generated');
    expect(project.revision).toBe(0);
    expect(project.name).toBe('Orders');
    expect(project.findings).toEqual([]);
    expect(project.nodes.every((n) => n.position.x === 0 && n.position.y === 0)).toBe(true);
    expect(project.generation).toEqual({
      toggles: { backups: true },
      model: 'haiku',
      generatedAt: '2026-10-18T10:00:00.000Z',
      contentHash: graphContentHash(project),
    });
    expect(project.requirements.map((r) => [r.id, r.status, r.provenance])).toEqual([
      ['R1', 'confirmed', undefined],
      ['T-backups', 'confirmed', 'toggle'],
      ['I1', 'inferred', 'ai'],
      ['I2', 'inferred', 'ai'],
    ]);
    // The renamed requirement keeps its references.
    expect(project.nodes[0]?.requirementIds).toEqual(['R1', 'I2']);
  });

  it('renames an inferred id that collides with a fixed id', async () => {
    const g = graph(true);
    g.inferredRequirements = [{ id: 'R1', text: 'Duplicate', type: 'functional' }];
    const { llm } = fake(g);
    const { project } = await generateArchitecture(llm, awsCatalog, input({ model: 'sonnet' }));
    expect(project.requirements.map((r) => r.id)).toEqual(['R1', 'I1']);
    // References to a colliding id keep pointing at the fixed requirement.
    expect(project.nodes[1]?.requirementIds).toEqual(['R1']);
  });

  it('throws GenerationError when the repaired output is still schema-invalid', async () => {
    const { llm, requests } = fake(graph(false), { name: 'broken' });
    const err = await generateArchitecture(llm, awsCatalog, input()).catch((e: unknown) => e);
    expect(requests).toHaveLength(2);
    expect(err).toBeInstanceOf(GenerationError);
    expect((err as GenerationError).code).toBe('schema_invalid');
    expect((err as GenerationError).usage).toHaveLength(2);
    expect((err as GenerationError).usage.every((u) => u.costMicroUsd > 0)).toBe(true);
  });

  it('throws GenerationError on non-JSON output', async () => {
    const { llm } = fake('not json');
    await expect(
      generateArchitecture(llm, awsCatalog, input({ model: 'sonnet' })),
    ).rejects.toBeInstanceOf(GenerationError);
  });

  it('still sends uncovered You-decide requirements to repair (VR-012 is editor-only for them)', async () => {
    const { llm, requests } = fake(graph(true));
    const r = await generateArchitecture(
      llm,
      awsCatalog,
      input({
        questions: [
          { topic: 'auth-methods', text: 'How do users sign in?', suggestions: ['Email', 'SSO'] },
        ],
        answers: { 'auth-methods': YOU_DECIDE },
      }),
    );
    expect(requests).toHaveLength(2);
    expect(JSON.stringify(requests[1]?.messages.at(-1))).toContain('C-auth-methods');
    // The editor does not show it.
    expect(
      validateProject(r.project, awsCatalog).filter((f) =>
        f.requirementIds.includes('C-auth-methods'),
      ),
    ).toEqual([]);
  });

  it('never sends info findings to repair', async () => {
    const g = graph(true);
    const infoOnly = { ...g, nodes: [...g.nodes, node('table', 'aws.dynamodb', ['R1'])] };
    const { llm, requests } = fake(infoOnly);
    const r = await generateArchitecture(llm, awsCatalog, input());
    // The unconnected table also raises VR-026, a warning the repair turn never gets.
    const severities = validateProject(r.project, awsCatalog)
      .filter((f) => !EDITOR_ONLY_RULES.includes(f.ruleId ?? ''))
      .map((f) => f.severity);
    expect(validateProject(r.project, awsCatalog).map((f) => f.ruleId)).toContain('VR-026');
    expect(severities).toContain('info');
    expect(severities).not.toContain('error');
    expect(severities).not.toContain('warning');
    expect(requests).toHaveLength(1);
    expect(r.repairTurnsUsed).toBe(0);
  });
});

describe('info findings in the repair turn (GPT Luna only)', () => {
  const g = graph(true);
  // An unencrypted DynamoDB table: VR-008 (info), no error or warning.
  const infoOnly = { ...g, nodes: [...g.nodes, node('table', 'aws.dynamodb', ['R1'])] };
  // An unresolved node: VR-015 (info), which is never sent.
  const unresolvedOnly = {
    ...g,
    nodes: [
      ...g.nodes,
      {
        ...node('legacy', 'UNRESOLVED', ['R1']),
        unresolved: { name: 'AWS Mainframe Modernization', rationale: 'Not in the catalog' },
      },
    ],
  };

  it('never sends VR-015', async () => {
    const { llm, requests } = fake(unresolvedOnly);
    const r = await generateArchitecture(llm, awsCatalog, input({ model: 'gpt-luna' }));
    expect(r.firstDraftFindings.map((f) => f.ruleId)).toContain('VR-015');
    expect(requests).toHaveLength(1);
    expect(r.repairTurnsUsed).toBe(0);
  });

  it('keeps the errors-and-warnings message for Haiku and Flash-Lite', async () => {
    for (const model of ['haiku', 'gemini-flash-lite'] as const) {
      const { llm, requests } = fake(graph(false), graph(true));
      await generateArchitecture(llm, awsCatalog, input({ model }));
      const repair = requests[1]?.messages[2]?.content ?? '';
      expect(repair).toContain('VR-004');
      expect(repair).not.toContain('info finding');
    }
  });

  it('info findings alone trigger no repair for Haiku and Flash-Lite', async () => {
    for (const model of ['haiku', 'gemini-flash-lite'] as const) {
      const { llm, requests } = fake(infoOnly);
      const r = await generateArchitecture(llm, awsCatalog, input({ model }));
      expect(r.firstDraftFindings.map((f) => f.ruleId)).toContain('VR-008');
      expect(requests).toHaveLength(1);
    }
  });

  it('info findings alone get one repair turn for GPT Luna', async () => {
    const { llm, requests } = fake(infoOnly, graph(true));
    const r = await generateArchitecture(llm, awsCatalog, input({ model: 'gpt-luna' }));
    expect(requests).toHaveLength(2);
    expect(r.repairTurnsUsed).toBe(1);
    expect(requests[1]?.messages[2]?.content).toContain('VR-008');
  });
});

describe('repairFindings', () => {
  const f = (severity: 'error' | 'warning' | 'info', ruleId: string) =>
    ({ severity, ruleId, explanation: ruleId }) as Finding;
  const all = [
    f('error', 'VR-009'),
    f('warning', 'VR-004'),
    f('info', 'VR-008'),
    f('info', 'VR-015'),
  ];

  it('sends errors and warnings, and only the listed info rules', () => {
    expect(repairFindings(all).map((x) => x.ruleId)).toEqual(['VR-009', 'VR-004']);
    expect(repairFindings(all, ['VR-008']).map((x) => x.ruleId)).toEqual([
      'VR-009',
      'VR-004',
      'VR-008',
    ]);
  });

  it('never sends the editor-only VR-026 (not connected) warning', () => {
    expect(repairFindings([...all, f('warning', 'VR-026')]).map((x) => x.ruleId)).toEqual([
      'VR-009',
      'VR-004',
    ]);
  });
});

describe('prioritizedRepairMessage', () => {
  const f = (severity: 'error' | 'warning' | 'info', ruleId: string) =>
    ({ severity, ruleId, explanation: ruleId, nodeIds: [], edgeIds: [] }) as unknown as Finding;

  it('lists errors and warnings before info findings and asks for info only after them', () => {
    const msg = prioritizedRepairMessage([
      f('info', 'VR-008'),
      f('warning', 'VR-018'),
      f('error', 'VR-009'),
    ]);
    expect(msg.indexOf('VR-009')).toBeLessThan(msg.indexOf('VR-008'));
    expect(msg.indexOf('VR-018')).toBeLessThan(msg.indexOf('Lower priority (info findings):'));
    expect(msg.indexOf('Lower priority (info findings):')).toBeLessThan(msg.indexOf('VR-008'));
    expect(msg).toContain(
      'Only then apply each info finding, if it fits the requirements and does not undo an error or warning fix',
    );
  });

  it('equals the plain repair message when no info finding is sent', () => {
    const sent = [f('warning', 'VR-018'), f('error', 'VR-009')];
    expect(prioritizedRepairMessage(sent)).toBe(repairMessageFor(sent));
  });

  it('omits the errors and warnings list when only info findings are sent', () => {
    const msg = prioritizedRepairMessage([f('info', 'VR-008')]);
    expect(msg).not.toContain('Errors and warnings:');
    expect(msg).toContain('Lower priority (info findings):');
  });
});

describe('draftArchitecture and repairDraft', () => {
  it('draftArchitecture returns the first draft, its findings and one usage entry', async () => {
    const { llm } = fake(graph(false));
    const draft = await draftArchitecture(llm, awsCatalog, input());
    expect(draft.findings.map((f) => f.ruleId)).toContain('VR-004');
    expect(draft.usage).toHaveLength(1);
    expect(draft.messages).toHaveLength(1);
  });

  it('repairDraft repairs from the given draft without mutating it', async () => {
    const { llm, requests } = fake(graph(false), graph(true), graph(true));
    const draft = await draftArchitecture(llm, awsCatalog, input());
    const a = await repairDraft(llm, awsCatalog, input(), draft, 'message A');
    const b = await repairDraft(llm, awsCatalog, input(), draft, 'message B');
    expect(requests[1]?.messages).toHaveLength(3);
    expect(requests[1]?.messages[2]?.content).toBe('message A');
    expect(requests[2]?.messages).toHaveLength(3);
    expect(requests[2]?.messages[2]?.content).toBe('message B');
    expect(draft.messages).toHaveLength(1);
    expect(draft.usage).toHaveLength(1);
    expect(a.usage).toHaveLength(2);
    expect(b.usage).toHaveLength(2);
  });

  it('repairDraftFresh keeps the request and the current design, and drops the turns between', async () => {
    const { llm, requests } = fake(graph(false), graph(false), graph(true), graph(true));
    const draft = await draftArchitecture(llm, awsCatalog, input());
    const turn1 = await repairDraft(llm, awsCatalog, input(), draft, 'turn 1');
    const continued = await repairDraft(llm, awsCatalog, input(), turn1, 'turn 2');
    const fresh = await repairDraftFresh(llm, awsCatalog, input(), turn1, 'turn 2');

    expect(requests[2]?.messages).toHaveLength(5);
    const sent = requests[3]!.messages;
    expect(sent).toEqual([
      draft.messages[0],
      { role: 'assistant', content: turn1.text },
      { role: 'user', content: 'turn 2' },
    ]);
    expect(requests[3]?.system).toBe(requests[2]?.system);
    expect(turn1.messages).toHaveLength(3);
    expect(continued.usage).toHaveLength(3);
    expect(fresh.usage).toHaveLength(3);
    expect(fresh.messages).toEqual(sent);
  });
});

describe('generateArchitecture: lead turn (GPT Luna)', () => {
  const luna = () => input({ model: 'gpt-luna' });
  const user = (r: LlmRequest | undefined) => String(r?.messages.at(-1)?.content);

  it('sends VR-018 alone first, then the rest with info findings in a fresh turn', async () => {
    const { llm, requests } = fake(
      albGraph(false, false),
      albGraph(false, true),
      albGraph(true, true),
    );
    const r = await generateArchitecture(llm, awsCatalog, luna());
    expect(requests).toHaveLength(3);
    expect(r.repairTurnsUsed).toBe(2);
    expect(r.usage).toHaveLength(3);

    expect(requests[1]?.messages).toHaveLength(3);
    expect(user(requests[1])).toContain('VR-018');
    expect(user(requests[1])).not.toContain('VR-004');
    expect(user(requests[1])).not.toContain('VR-008');

    const fresh = requests[2]!.messages;
    expect(fresh).toHaveLength(3);
    expect(fresh[0]).toEqual(requests[0]!.messages[0]);
    expect(fresh[1]).toEqual({ role: 'assistant', content: JSON.stringify(albGraph(false, true)) });
    expect(user(requests[2])).toContain('VR-004');
    expect(user(requests[2])).toContain('VR-008');
    expect(user(requests[2])).not.toContain('VR-018');
    expect(r.firstDraftFindings.map((f) => f.ruleId)).toContain('VR-018');
  });

  it('runs one continued turn with info findings when the draft has no VR-018', async () => {
    const { llm, requests } = fake(albGraph(false, true), albGraph(true, true));
    const r = await generateArchitecture(llm, awsCatalog, luna());
    expect(requests).toHaveLength(2);
    expect(r.repairTurnsUsed).toBe(1);
    expect(requests[1]?.messages).toHaveLength(3);
    expect(user(requests[1])).toContain('VR-004');
    expect(user(requests[1])).toContain('VR-008');
  });

  it('keeps Haiku on one turn with errors and warnings only', async () => {
    const { llm, requests } = fake(albGraph(false, false), albGraph(true, true));
    const r = await generateArchitecture(llm, awsCatalog, input());
    expect(requests).toHaveLength(2);
    expect(r.repairTurnsUsed).toBe(1);
    expect(user(requests[1])).toContain('VR-018');
    expect(user(requests[1])).toContain('VR-004');
    expect(user(requests[1])).not.toContain('VR-008');
  });

  it('leadFindings: none without lead rules or repair turns', async () => {
    const { findings } = await draftArchitecture(
      fake(albGraph(false, false)).llm,
      awsCatalog,
      input(),
    );
    expect(leadFindings(findings, { repairTurns: 1, repairLeadRules: ['VR-018'] })).toHaveLength(1);
    expect(leadFindings(findings, { repairTurns: 0, repairLeadRules: ['VR-018'] })).toEqual([]);
    expect(leadFindings(findings, { repairTurns: 1 })).toEqual([]);
  });
});
