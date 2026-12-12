import { describe, expect, it } from 'vitest';
import {
  Advice,
  GapTopic,
  Project,
  PROJECT_SCHEMA_VERSION,
  ReviewRequest,
  ReviewTopic,
  adviceState,
  adviceSummary,
  basisHash,
  currentAdvice,
  graphContentHash,
  migrateProject,
  sameTopic,
  setAdviceStatus,
  type SecondOpinion,
} from './index.js';

const node = (id: string, label = id) => ({
  id,
  provider: 'aws' as const,
  serviceId: 'aws.cloudwatch',
  label,
  position: { x: 0, y: 0 },
});

const base: Project = Project.parse({
  schemaVersion: PROJECT_SCHEMA_VERSION,
  projectId: 'p',
  name: 'Test',
  revision: 0,
  providerContext: ['aws'],
  catalogSnapshot: { aws: 'test' },
  nodes: [node('n1'), node('n2')],
});

const mkAdvice = (id: string, over: Partial<Advice> = {}): Advice => {
  const cited = { requirementIds: [], nodeIds: ['n1'], edgeIds: [], containerIds: [] };
  return Advice.parse({
    id,
    area: 'cost',
    title: 'Title',
    noticed: 'Noticed',
    whyHere: 'Why',
    action: 'Act',
    ...cited,
    basisHash: basisHash(base, cited),
    ...over,
  });
};

const opinion = (id: string, createdAt: string, advice: Advice[]): SecondOpinion => ({
  id,
  createdAt,
  model: 'sonnet',
  contentHash: graphContentHash(base),
  questionsAsked: [],
  advice,
});

const a1 = mkAdvice('a1');
const withAdvice: Project = {
  ...base,
  secondOpinions: [
    opinion('o1', '2026-12-01T10:00:00.000Z', [a1, mkAdvice('a2', { status: 'done' })]),
    opinion('o2', '2026-12-05T10:00:00.000Z', [mkAdvice('a3')]),
  ],
};
const find = (p: Project, id: string) =>
  p.secondOpinions.flatMap((o) => o.advice).find((a) => a.id === id);

describe('schema 1.5.0', () => {
  it('migrates a 1.4.0 project to 1.5.0 with no second opinions', () => {
    const { secondOpinions, ...v14 } = base;
    void secondOpinions;
    const p = migrateProject({ ...v14, schemaVersion: '1.4.0' });
    expect(p.schemaVersion).toBe('1.5.0');
    expect(p.secondOpinions).toEqual([]);
  });
  it('leaves graphContentHash unchanged when advice is added', () => {
    expect(graphContentHash(withAdvice)).toBe(graphContentHash(base));
  });
  it('keeps GapTopic unchanged and extends it for reviews', () => {
    expect(GapTopic.options).toHaveLength(9);
    expect(ReviewTopic.options).toHaveLength(12);
    expect(ReviewTopic.options).toContain('cost-sensitivity');
  });
  it('defaults questionsAsked and skipped on a review request', () => {
    const r = ReviewRequest.parse({ project: base, mode: 'advice-only' });
    expect(r.questionsAsked).toEqual([]);
    expect(r.skipped).toEqual([]);
  });
});

describe('advice caps', () => {
  it('rejects advice longer than the caps', () => {
    expect(Advice.safeParse({ ...a1, title: 'x'.repeat(121) }).success).toBe(false);
    expect(Advice.safeParse({ ...a1, noticed: 'x'.repeat(501) }).success).toBe(false);
    expect(Advice.safeParse({ ...a1, statusNote: 'x'.repeat(501) }).success).toBe(false);
    expect(Advice.safeParse({ ...a1, title: 'x'.repeat(120) }).success).toBe(true);
  });
  it('rejects more than 10 advice items per record', () => {
    const many = Array.from({ length: 11 }, (_, i) => mkAdvice(`m${i}`));
    const bad = { ...withAdvice, secondOpinions: [opinion('o', '2026-12-01T10:00:00.000Z', many)] };
    expect(Project.safeParse(bad).success).toBe(false);
  });
});

describe('adviceState', () => {
  const rename = (p: Project, id: string): Project => ({
    ...p,
    nodes: p.nodes.map((n) => (n.id === id ? { ...n, label: 'Renamed' } : n)),
  });
  it('is open when nothing cited changed', () => {
    expect(adviceState(base, a1)).toBe('open');
  });
  it('marks open advice outdated when a cited node changes', () => {
    expect(adviceState(rename(base, 'n1'), a1)).toBe('outdated');
  });
  it('ignores changes to elements that are not cited', () => {
    expect(adviceState(rename(base, 'n2'), a1)).toBe('open');
  });
  it('does not mark advice outdated when only layout changes', () => {
    const moved = {
      ...base,
      nodes: base.nodes.map((n) => (n.id === 'n1' ? { ...n, position: { x: 99, y: 9 } } : n)),
    };
    expect(adviceState(moved, a1)).toBe('open');
  });
  it('never marks done or dismissed advice outdated', () => {
    expect(adviceState(rename(base, 'n1'), { ...a1, status: 'done' })).toBe('done');
    expect(adviceState(rename(base, 'n1'), { ...a1, status: 'dismissed' })).toBe('dismissed');
  });
});

describe('advice helpers', () => {
  it('lists current advice newest record first', () => {
    expect(currentAdvice(withAdvice).map((x) => x.advice.id)).toEqual(['a3', 'a1', 'a2']);
    expect(currentAdvice(withAdvice)[0]?.opinion.id).toBe('o2');
  });
  it('counts done advice in the summary', () => {
    expect(adviceSummary(withAdvice)).toEqual({ total: 3, done: 1 });
  });
  it('sets a dismissed status with a note and timestamp', () => {
    const p2 = setAdviceStatus(
      withAdvice,
      'a1',
      'dismissed',
      'Budget approved',
      new Date('2026-12-10T10:00:00Z'),
    );
    expect(find(p2, 'a1')).toMatchObject({
      status: 'dismissed',
      statusNote: 'Budget approved',
      statusChangedAt: '2026-12-10T10:00:00.000Z',
    });
    expect(find(p2, 'a2')?.status).toBe('done');
    expect(find(withAdvice, 'a1')?.status).toBe('open');
  });
});

describe('sameTopic', () => {
  it('matches the same area with a shared component, connector, container or fact', () => {
    expect(sameTopic(mkAdvice('a'), mkAdvice('b'))).toBe(true);
    expect(
      sameTopic(
        mkAdvice('a', { nodeIds: [], factIds: ['f1'] }),
        mkAdvice('b', { nodeIds: ['n2'], factIds: ['f1'] }),
      ),
    ).toBe(true);
  });

  it('does not match a different area or nothing shared', () => {
    expect(sameTopic(mkAdvice('a'), mkAdvice('b', { area: 'security' }))).toBe(false);
    expect(sameTopic(mkAdvice('a'), mkAdvice('b', { nodeIds: ['n2'] }))).toBe(false);
  });

  it('does not match two pieces of advice that cite nothing', () => {
    expect(sameTopic(mkAdvice('a', { nodeIds: [] }), mkAdvice('b', { nodeIds: [] }))).toBe(false);
  });
});

describe('alsoRaisedBy and repeatsLeftOut', () => {
  it('are optional, so 0.5.0 files still parse', () => {
    expect(mkAdvice('a').alsoRaisedBy).toBeUndefined();
    expect(
      Advice.parse({
        ...mkAdvice('a'),
        alsoRaisedBy: [{ opinionId: 'o2', model: 'gpt-sol', at: '2026-12-01T10:00:00.000Z' }],
      }).alsoRaisedBy,
    ).toHaveLength(1);
  });
});
