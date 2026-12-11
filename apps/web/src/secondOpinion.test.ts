import {
  Advice,
  basisHash,
  graphContentHash,
  Project,
  PROJECT_SCHEMA_VERSION,
  type ReviewQuestion,
  type SecondOpinion,
} from '@cloudarchitect/domain';
import { describe, expect, it } from 'vitest';
import { applyAnswers, applyOpinion, replaceWithGenerated } from './secondOpinion';

const base: Project = Project.parse({
  schemaVersion: PROJECT_SCHEMA_VERSION,
  projectId: 'p',
  name: 'Test',
  revision: 0,
  providerContext: ['aws'],
  catalogSnapshot: { aws: 'test' },
  nodes: [
    {
      id: 'n1',
      provider: 'aws',
      serviceId: 'aws.cloudwatch',
      label: 'n1',
      position: { x: 0, y: 0 },
    },
  ],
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

const opinion = (id: string, advice: Advice[]): SecondOpinion => ({
  id,
  createdAt: '2026-12-01T10:00:00.000Z',
  model: 'sonnet',
  contentHash: graphContentHash(base),
  questionsAsked: [],
  advice,
});

const withAdvice: Project = {
  ...base,
  secondOpinions: [opinion('o1', [mkAdvice('a1'), mkAdvice('a2', { status: 'dismissed' })])],
};
const find = (p: Project, id: string) =>
  p.secondOpinions.flatMap((o) => o.advice).find((a) => a.id === id);
const now = new Date('2026-12-10T10:00:00Z');

describe('applyOpinion', () => {
  const next = opinion('o2', [mkAdvice('a3')]);

  it('appends the opinion and resolves earlier open advice', () => {
    const p = applyOpinion(
      withAdvice,
      { status: 'advice', opinion: next, resolvedAdviceIds: ['a1'], usage: { costUsd: 0.01 } },
      now,
    );
    expect(p.secondOpinions).toHaveLength(2);
    expect(find(p, 'a1')).toMatchObject({
      status: 'done',
      statusNote: 'Resolved by a later second opinion',
      statusChangedAt: now.toISOString(),
    });
    expect(find(p, 'a3')?.status).toBe('open');
    expect(find(withAdvice, 'a1')?.status).toBe('open');
  });

  it('leaves dismissed advice and unknown ids alone', () => {
    const p = applyOpinion(
      withAdvice,
      { status: 'advice', opinion: next, resolvedAdviceIds: ['a2', 'nope'], usage: { costUsd: 0 } },
      now,
    );
    expect(find(p, 'a2')).toMatchObject({ status: 'dismissed' });
    expect(find(p, 'a2')?.statusNote).toBeUndefined();
  });
});

describe('applyAnswers', () => {
  const q: ReviewQuestion = {
    topic: 'user-scale',
    text: 'How many users?',
    suggestions: ['Hundreds', 'Millions'],
  };

  it('adds C-<topic> requirements for answers and replaces an earlier answer', () => {
    const once = applyAnswers(base, { 'user-scale': 'Hundreds' }, [q]);
    const twice = applyAnswers(once, { 'user-scale': 'Millions' }, [q]);
    expect(twice.requirements.filter((r) => r.id === 'C-user-scale')).toEqual([
      {
        id: 'C-user-scale',
        text: 'How many users? Millions',
        type: 'functional',
        status: 'confirmed',
        provenance: 'clarification',
      },
    ]);
  });

  it('adds nothing for skipped topics', () => {
    expect(applyAnswers(base, {}, [q]).requirements).toEqual(base.requirements);
  });
});

describe('replaceWithGenerated', () => {
  it('starts the generated project with no second opinions, in the current project id', () => {
    // A generated project that somehow carries advice still starts empty.
    const generated = { ...withAdvice, projectId: 'gen', revision: 0 };
    const p = replaceWithGenerated(generated, { ...withAdvice, revision: 7 });
    expect(p.secondOpinions).toEqual([]);
    expect(p.projectId).toBe('p');
    expect(p.revision).toBe(8);
    expect(replaceWithGenerated(generated, undefined).projectId).toBe('gen');
  });
});
