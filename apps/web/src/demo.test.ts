import { awsCatalog, samples } from '@cloudarchitect/catalog';
import {
  basisHash,
  graphContentHash,
  migrateProject,
  validateProject,
  type SecondOpinion,
} from '@cloudarchitect/domain';
import { describe, expect, it } from 'vitest';
import {
  DEMO_EXAMPLE,
  DEMO_OPINION_UNAVAILABLE,
  demoBootSelection,
  demoExampleNote,
  INSTALL_URL,
  withDemoExample,
} from './demo';

describe('demoBootSelection', () => {
  const project = migrateProject(samples.myblog);

  it("selects the first finding's node in the sample", () => {
    const first = validateProject(project, awsCatalog)[0];
    expect(first).toBeDefined();
    const expected =
      first!.nodeIds[0] ??
      first!.containerIds[0] ??
      project.edges.find((e) => e.id === first!.edgeIds[0])?.target;
    expect(expected).toBeTruthy();
    expect(demoBootSelection(project)).toBe(expected);
  });

  it('selects nothing when there are no findings', () => {
    expect(demoBootSelection({ ...project, nodes: [], edges: [], containers: [] })).toBeUndefined();
  });
});

describe('INSTALL_URL', () => {
  it('points at the install section', () => {
    expect(INSTALL_URL).toBe('https://github.com/aliaksandr-liapin/cloudarchitect-lite#install');
  });
});

describe('withDemoExample', () => {
  const sample = migrateProject(samples.myblog);
  const example: SecondOpinion = {
    id: 'ex',
    createdAt: '2026-12-14T17:05:00.000Z',
    model: 'sonnet',
    contentHash: graphContentHash(sample),
    questionsAsked: [],
    advice: [],
  };

  it('adds the example to the sample when it has no second opinion yet', () => {
    expect(withDemoExample(sample, sample.projectId, example).secondOpinions).toEqual([example]);
  });

  it('leaves a sample that already has second opinions alone', () => {
    const asked = { ...sample, secondOpinions: [{ ...example, id: 'own' }] };
    expect(withDemoExample(asked, sample.projectId, example)).toBe(asked);
  });

  it('leaves other projects alone', () => {
    const other = { ...sample, projectId: 'imported' };
    expect(withDemoExample(other, sample.projectId, example)).toBe(other);
  });

  it('does nothing without an example', () => {
    expect(withDemoExample(sample, sample.projectId, undefined)).toBe(sample);
  });

  it('says it is a recorded example from a real run, with model and date', () => {
    expect(demoExampleNote(example)).toBe(
      'Example: a real second opinion from Claude Sonnet 5.5 on this sample, recorded 14 Dec 2026.',
    );
  });
});

describe('DEMO_EXAMPLE', () => {
  it('is a valid second opinion on the current sample, with advice and nothing outdated', () => {
    const sample = migrateProject(samples.myblog);
    expect(DEMO_EXAMPLE).toBeDefined();
    expect(DEMO_EXAMPLE!.advice.length).toBeGreaterThan(0);
    const withEx = withDemoExample(sample, sample.projectId, DEMO_EXAMPLE);
    for (const a of DEMO_EXAMPLE!.advice) {
      expect(a.basisHash).toBe(basisHash(withEx, a));
    }
  });
});

describe('DEMO_OPINION_UNAVAILABLE', () => {
  it('explains why the button is off in the demo', () => {
    expect(DEMO_OPINION_UNAVAILABLE).toBe(
      'This demo has no AI. Install CloudArchitect Lite with your own key to ask about your own design.',
    );
  });
});
