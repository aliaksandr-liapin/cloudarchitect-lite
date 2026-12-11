import {
  Advice,
  basisHash,
  graphContentHash,
  Project,
  PROJECT_SCHEMA_VERSION,
  type SecondOpinion,
} from '@cloudarchitect/domain';
import { describe, expect, it } from 'vitest';
import { adviceMarks } from './adviceMarks';

const base: Project = Project.parse({
  schemaVersion: PROJECT_SCHEMA_VERSION,
  projectId: 'p',
  name: 'Test',
  revision: 0,
  providerContext: ['aws'],
  catalogSnapshot: { aws: 'test' },
  requirements: [{ id: 'R1', text: 'Fast', type: 'functional', status: 'confirmed' }],
  containers: [{ id: 'vpc', kind: 'vpc', label: 'VPC' }],
  nodes: [
    { id: 'a', provider: 'aws', serviceId: 'aws.lambda', label: 'A', position: { x: 0, y: 0 } },
    { id: 'b', provider: 'aws', serviceId: 'aws.sqs', label: 'B', position: { x: 0, y: 0 } },
  ],
  edges: [{ id: 'e1', source: 'a', target: 'b', kind: 'invoke' }],
});

type Cited = Pick<Advice, 'nodeIds' | 'edgeIds' | 'containerIds'>;
const mk = (id: string, cited: Partial<Cited>, over: Partial<Advice> = {}): Advice => {
  const c = { requirementIds: ['R1'], nodeIds: [], edgeIds: [], containerIds: [], ...cited };
  return Advice.parse({
    id,
    area: 'cost',
    title: 't',
    noticed: 'n',
    whyHere: 'w',
    action: 'a',
    ...c,
    basisHash: basisHash(base, c),
    ...over,
  });
};
const opinion = (advice: Advice[]): SecondOpinion => ({
  id: 'o1',
  createdAt: '2026-12-10T10:00:00.000Z',
  model: 'sonnet',
  contentHash: graphContentHash(base),
  questionsAsked: [],
  advice,
});

describe('adviceMarks', () => {
  it('counts open advice per element and flags outdated', () => {
    const p = {
      ...base,
      secondOpinions: [
        opinion([
          mk('x1', { nodeIds: ['a'] }),
          mk('x2', { nodeIds: ['a', 'b'] }),
          mk('x3', { containerIds: ['vpc'] }),
          // A connector's advice goes on the component it points at, as for checks.
          mk('x4', { edgeIds: ['e1'] }),
        ]),
      ],
    };
    const marks = adviceMarks(p);
    expect(marks.get('a')).toEqual({ count: 2, outdated: false });
    expect(marks.get('b')).toEqual({ count: 2, outdated: false });
    expect(marks.get('vpc')).toEqual({ count: 1, outdated: false });

    const changed = { ...p, nodes: p.nodes.map((n) => (n.id === 'b' ? { ...n, label: 'B2' } : n)) };
    expect(adviceMarks(changed).get('b')).toEqual({ count: 2, outdated: true });
    expect(adviceMarks(changed).get('a')).toEqual({ count: 2, outdated: true });
  });

  it('ignores done and dismissed advice', () => {
    const p = {
      ...base,
      secondOpinions: [
        opinion([
          mk('x1', { nodeIds: ['a'] }, { status: 'done' }),
          mk('x2', { nodeIds: ['a'] }, { status: 'dismissed', statusNote: 'no' }),
        ]),
      ],
    };
    expect(adviceMarks(p).size).toBe(0);
  });
});
