import { awsCatalog } from '@cloudarchitect/catalog';
import {
  Advice,
  basisHash,
  graphContentHash,
  Project,
  PROJECT_SCHEMA_VERSION,
  type SecondOpinion,
} from '@cloudarchitect/domain';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DismissForm, dismissNote, SecondOpinionPanel } from './SecondOpinionPanel';

const fact = awsCatalog.facts[0]!;

const base: Project = Project.parse({
  schemaVersion: PROJECT_SCHEMA_VERSION,
  projectId: 'p',
  name: 'Bookstore',
  revision: 0,
  providerContext: ['aws'],
  catalogSnapshot: { aws: 'test' },
  requirements: [
    { id: 'R1', text: '2,000 visitors a day', type: 'functional', status: 'confirmed' },
  ],
  nodes: [
    {
      id: 'db',
      provider: 'aws',
      serviceId: 'aws.rds',
      label: 'Orders DB',
      position: { x: 0, y: 0 },
    },
  ],
});

const mkAdvice = (id: string, over: Partial<Advice> = {}, p: Project = base): Advice => {
  const cited = { requirementIds: ['R1'], nodeIds: ['db'], edgeIds: [], containerIds: [] };
  return Advice.parse({
    id,
    area: 'cost',
    title: 'Database is oversized',
    noticed: 'Multi-AZ Aurora for the orders.',
    whyHere: 'Only 2,000 visitors a day.',
    action: 'Use a single small instance.',
    ...cited,
    factIds: [fact.id],
    docUrls: ['https://docs.aws.amazon.com/rds/'],
    basisHash: basisHash(p, cited),
    ...over,
  });
};

const opinion = (
  id: string,
  advice: Advice[],
  over: Partial<SecondOpinion> = {},
): SecondOpinion => ({
  id,
  createdAt: '2026-12-10T14:32:00.000Z',
  model: 'sonnet',
  contentHash: graphContentHash(base),
  questionsAsked: [],
  advice,
  ...over,
});

const render = (project: Project, checks = 2) =>
  renderToStaticMarkup(
    <SecondOpinionPanel
      project={project}
      checks={checks}
      onStatus={vi.fn()}
      onSelect={vi.fn()}
      onAsk={vi.fn()}
      busy={false}
    />,
  );

const withOne = { ...base, secondOpinions: [opinion('o1', [mkAdvice('a1')])] };

describe('SecondOpinionPanel', () => {
  it('explains what the window is', () => {
    const html = render(base);
    expect(html).toContain(
      'AI advice for this app, based on its requirements and AWS facts. Can be wrong; you decide.',
    );
    expect(html).toContain('Get a second opinion');
  });

  it('shows noticed, why here, action and the basis for each item', () => {
    const html = render(withOne);
    for (const text of [
      'Database is oversized',
      'Multi-AZ Aurora for the orders.',
      'Only 2,000 visitors a day.',
      'Use a single small instance.',
      'R1: 2,000 visitors a day',
      'Orders DB',
      fact.statement,
      `href="${fact.evidence[0]!.sourceUrl}"`,
      'href="https://docs.aws.amazon.com/rds/"',
    ])
      expect(html).toContain(text);
    expect(html).toContain('>Done<');
    expect(html).toContain('>Dismiss<');
  });

  it('names the model on each record and on each piece of advice', () => {
    const html = render(withOne);
    // The name already says Claude, so no provider is added.
    expect(html).toContain('· Claude Sonnet 5.5</h3>');
    expect(html).toContain(
      '<span class="advice-model small muted" title="The model that gave this advice">Claude Sonnet 5.5</span>',
    );
  });

  it('shows "removed requirement" for a cited requirement that no longer exists', () => {
    const html = render({ ...withOne, requirements: [] });
    expect(html).toContain('R1: removed requirement');
  });

  it('shows outdated items with their marker', () => {
    const renamed = {
      ...withOne,
      nodes: withOne.nodes.map((n) => ({ ...n, label: 'Renamed DB' })),
    };
    const html = render(renamed);
    expect(html).toContain('outdated');
    expect(html).toContain('The diagram changed here since this advice.');
  });

  it('shows done and dismissed items with their note and a Reopen button', () => {
    const p = {
      ...base,
      secondOpinions: [
        opinion('o1', [mkAdvice('a1', { status: 'dismissed', statusNote: 'We expect growth' })]),
      ],
    };
    const html = render(p);
    expect(html).toContain('dismissed');
    expect(html).toContain('We expect growth');
    expect(html).toContain('>Reopen<');
    expect(html).not.toContain('>Dismiss<');
  });

  it('shows the empty result line', () => {
    const html = render({ ...base, secondOpinions: [opinion('o1', [])] });
    expect(html).toContain('Nothing app-specific to add. Checks: 2 open.');
  });

  it('names the other models that gave the same advice', () => {
    const a1 = mkAdvice('a1', {
      alsoRaisedBy: [{ opinionId: 'o2', model: 'gpt-sol', at: '2026-12-11T10:00:00.000Z' }],
    });
    const html = render({ ...base, secondOpinions: [opinion('o1', [a1])] });
    expect(html).toContain('Also raised by GPT-6.1 Sol · OpenAI');
  });

  it('says what a record with only repeats did instead of "nothing to add"', () => {
    const a1 = mkAdvice('a1', {
      alsoRaisedBy: [{ opinionId: 'o2', model: 'gpt-sol', at: '2026-12-11T10:00:00.000Z' }],
    });
    const html = render({
      ...base,
      secondOpinions: [
        opinion('o1', [a1]),
        opinion('o2', [], {
          model: 'gpt-sol',
          createdAt: '2026-12-11T10:00:00.000Z',
          repeatsLeftOut: 2,
        }),
      ],
    });
    expect(html).toContain(
      'Nothing new. Agreed with 1 piece of earlier advice. 2 repeats of earlier advice left out.',
    );
    expect(html).not.toContain('Nothing app-specific to add');
  });

  it('notes repeats left out under a record that also has new advice', () => {
    const html = render({
      ...base,
      secondOpinions: [opinion('o1', [mkAdvice('a1')], { repeatsLeftOut: 1 })],
    });
    expect(html).toContain('1 repeat of earlier advice left out.');
  });

  it('says when nothing is known after every question was skipped', () => {
    const questionsAsked = [
      { topic: 'traffic-pattern' as const, text: 'How busy?', suggestions: ['Low', 'High'] },
      { topic: 'cost-sensitivity' as const, text: 'Budget?', suggestions: ['Tight', 'Loose'] },
    ];
    const html = render({ ...base, secondOpinions: [opinion('o1', [], { questionsAsked })] });
    expect(html).toContain('Not enough known about this app to give specific advice.');
    expect(html).toContain('traffic pattern');
    expect(html).toContain('cost sensitivity');
    expect(html).not.toContain('Nothing app-specific to add.');
  });

  it('shows the plain empty line when a question was answered', () => {
    const questionsAsked = [
      { topic: 'traffic-pattern' as const, text: 'How busy?', suggestions: ['Low', 'High'] },
    ];
    const answered = {
      ...base,
      requirements: [
        ...base.requirements,
        {
          id: 'C-traffic-pattern',
          text: 'How busy? Low',
          type: 'functional' as const,
          status: 'confirmed' as const,
          provenance: 'clarification' as const,
        },
      ],
    };
    const html = render({ ...answered, secondOpinions: [opinion('o1', [], { questionsAsked })] });
    expect(html).toContain('Nothing app-specific to add. Checks: 2 open.');
  });

  it('lists records newest first', () => {
    const p = {
      ...base,
      secondOpinions: [
        opinion('o1', [mkAdvice('a1', { title: 'Older advice' })]),
        opinion('o2', [mkAdvice('a2', { title: 'Newer advice' })], {
          createdAt: '2026-12-11T09:00:00.000Z',
        }),
      ],
    };
    const html = render(p);
    expect(html.indexOf('Newer advice')).toBeLessThan(html.indexOf('Older advice'));
  });

  it('caps the dismiss reason at 500 characters, the most a saved project accepts', () => {
    const html = renderToStaticMarkup(
      <DismissForm
        title="Database is oversized"
        busy={false}
        onCancel={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    expect(html).toContain('aria-label="Why dismiss: Database is oversized"');
    expect(html).toContain('maxLength="500"');
    expect(() =>
      Advice.parse({ ...mkAdvice('a1'), status: 'dismissed', statusNote: 'x'.repeat(501) }),
    ).toThrow();
  });

  it('stores the dismiss reason trimmed and at most 500 characters, or none', () => {
    expect(dismissNote(`  ${'x'.repeat(600)}  `)).toBe('x'.repeat(500));
    expect(dismissNote('  We expect growth \n')).toBe('We expect growth');
    expect(dismissNote('   ')).toBeUndefined();
  });
});

describe('SecondOpinionPanel note', () => {
  it('shows a note above the records when given one', () => {
    const html = renderToStaticMarkup(
      <SecondOpinionPanel
        project={{ ...base, secondOpinions: [opinion('o1', [mkAdvice('a1')])] }}
        checks={0}
        onStatus={vi.fn()}
        onSelect={vi.fn()}
        onAsk={vi.fn()}
        busy={false}
        note="Example: a recorded run."
      />,
    );
    expect(html).toContain('<p class="opinion-note small">Example: a recorded run.</p>');
    expect(html.indexOf('Example: a recorded run.')).toBeLessThan(html.indexOf('opinion-record'));
  });
});
