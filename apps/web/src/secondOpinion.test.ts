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
  const next = opinion('o2', [mkAdvice('a3', { area: 'security' })]);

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

const respond = (o: SecondOpinion, resolvedAdviceIds: string[] = []) =>
  ({ status: 'advice', opinion: o, resolvedAdviceIds, usage: { costUsd: 0.01 } }) as const;
const byModel = (o: SecondOpinion, model: SecondOpinion['model']): SecondOpinion => ({
  ...o,
  model,
  createdAt: '2026-12-02T10:00:00.000Z',
});

describe('applyOpinion: overlap with earlier advice', () => {
  it('drops a repeat of dismissed advice when no open advice matches', () => {
    const dismissedOnly: Project = {
      ...base,
      secondOpinions: [opinion('o1', [mkAdvice('a2', { status: 'dismissed' })])],
    };
    const p = applyOpinion(dismissedOnly, respond(opinion('o2', [mkAdvice('a4')])), now);
    const o2 = p.secondOpinions.find((o) => o.id === 'o2')!;
    expect(o2.advice).toHaveLength(0);
    expect(o2.repeatsLeftOut).toBe(1);
    expect(find(p, 'a2')?.status).toBe('dismissed');
  });

  it('drops a repeat of done advice while its components are unchanged', () => {
    const doneOnly: Project = {
      ...base,
      secondOpinions: [opinion('o1', [mkAdvice('a1', { status: 'done' })])],
    };
    const p = applyOpinion(doneOnly, respond(opinion('o2', [mkAdvice('a4')])), now);
    expect(p.secondOpinions.find((o) => o.id === 'o2')!.repeatsLeftOut).toBe(1);
  });

  it('keeps advice on a done topic once its components changed', () => {
    const doneOnly: Project = {
      ...base,
      secondOpinions: [opinion('o1', [mkAdvice('a1', { status: 'done', basisHash: 'old' })])],
    };
    const p = applyOpinion(doneOnly, respond(opinion('o2', [mkAdvice('a4')])), now);
    expect(find(p, 'a4')?.status).toBe('open');
  });

  it('notes a second model agreeing with open advice instead of adding a copy', () => {
    const p = applyOpinion(
      withAdvice,
      respond(byModel(opinion('o2', [mkAdvice('a4')]), 'gpt-sol')),
      now,
    );
    expect(find(p, 'a4')).toBeUndefined();
    expect(find(p, 'a1')?.alsoRaisedBy).toEqual([
      { opinionId: 'o2', model: 'gpt-sol', at: '2026-12-02T10:00:00.000Z' },
    ]);
    expect(p.secondOpinions.find((o) => o.id === 'o2')!.repeatsLeftOut ?? 0).toBe(0);
  });

  it('counts the same model repeating its own open advice as left out', () => {
    const p = applyOpinion(withAdvice, respond(opinion('o2', [mkAdvice('a4')])), now);
    expect(find(p, 'a1')?.alsoRaisedBy).toBeUndefined();
    expect(p.secondOpinions.find((o) => o.id === 'o2')!.repeatsLeftOut).toBe(1);
  });

  it('replaces outdated open advice with the fresh one', () => {
    const stale: Project = {
      ...base,
      secondOpinions: [opinion('o1', [mkAdvice('a1', { basisHash: 'old' })])],
    };
    const p = applyOpinion(stale, respond(opinion('o2', [mkAdvice('a4')])), now);
    expect(find(p, 'a4')?.status).toBe('open');
    expect(find(p, 'a1')).toMatchObject({
      status: 'done',
      statusNote: 'Replaced by newer advice',
    });
  });

  it('keeps advice on a different topic', () => {
    const p = applyOpinion(
      withAdvice,
      respond(opinion('o2', [mkAdvice('a4', { area: 'security' })])),
      now,
    );
    expect(find(p, 'a4')?.status).toBe('open');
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
