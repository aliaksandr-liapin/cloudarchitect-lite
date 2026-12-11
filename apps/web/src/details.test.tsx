import { awsCatalog, samples } from '@cloudarchitect/catalog';
import {
  Advice,
  basisHash,
  migrateProject,
  type Finding,
  type Project,
} from '@cloudarchitect/domain';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Details, type Selection } from './Details';

const sample = migrateProject(samples.myblog);
const base: Project = {
  ...sample,
  requirements: [
    { id: 'r1', text: 'Be fast', type: 'functional', status: 'confirmed' },
    { id: 'r2', text: 'Be cheap', type: 'functional', status: 'confirmed' },
  ],
  containers: [
    {
      id: 'vpc',
      kind: 'vpc',
      label: 'VPC',
      position: { x: 0, y: 0 },
      size: { width: 300, height: 200 },
    },
    {
      id: 'sub',
      kind: 'subnet',
      label: 'Subnet',
      parentId: 'vpc',
      position: { x: 10, y: 10 },
      size: { width: 100, height: 100 },
      properties: { subnetType: 'public' },
    },
  ],
  nodes: [
    {
      id: 'a',
      serviceId: awsCatalog.services[0]!.id,
      provider: 'aws',
      label: 'Alpha',
      requirementIds: ['r1'],
      position: { x: 0, y: 0 },
      size: { width: 100, height: 60 },
    },
    {
      id: 'b',
      provider: 'aws',
      label: 'Beta',
      external: { kind: 'user', name: 'User' },
      requirementIds: [],
      position: { x: 200, y: 0 },
      size: { width: 100, height: 60 },
    },
  ],
  edges: [{ id: 'e1', source: 'a', target: 'b', kind: 'invoke', requirementIds: [] }],
};

const render = (
  selection: Selection,
  p: Project = base,
  disabled = false,
  findings: Finding[] = [],
) =>
  renderToStaticMarkup(
    <Details
      project={p}
      selection={selection}
      disabled={disabled}
      findings={findings}
      onEdit={vi.fn()}
    />,
  );

const svcNode = (id: string, serviceId: string, configuration?: Record<string, string | boolean>) =>
  ({
    id,
    serviceId,
    provider: 'aws',
    label: id,
    requirementIds: [],
    position: { x: 0, y: 0 },
    size: { width: 100, height: 60 },
    ...(configuration ? { configuration } : {}),
  }) as Project['nodes'][number];

const withSettings: Project = {
  ...base,
  nodes: [
    ...base.nodes,
    svcNode('t', 'aws.dynamodb', { encryption: 'KMS' }),
    svcNode('q', 'aws.sqs'),
    svcNode('fn', 'aws.lambda', { legacyFlag: true }),
  ],
  edges: [
    ...base.edges,
    { id: 'e2', source: 'q', target: 'fn', kind: 'event', requirementIds: [] },
  ],
};

describe('Details', () => {
  it('connector view shows its fields', () => {
    const html = render({ kind: 'edge', id: 'e1' });
    for (const label of ['Label', 'Kind', 'Protocol', 'Auth notes', 'Delete', 'Alpha', 'Beta'])
      expect(html).toContain(label);
    expect(html).toContain('aria-labelledby');
    expect(html).toContain('aria-label="Delete connector"');
    expect(html).toContain('<option value="invoke" selected="">Invoke</option>');
    expect(html).toContain('<option value="other">Other</option>');
  });

  it('node view lists requirements as checkboxes, linked ones checked', () => {
    const html = render({ kind: 'node', id: 'a' });
    expect(html).toContain('r1: Be fast');
    expect(html).toContain('r2: Be cheap');
    expect(html.match(/type="checkbox"/g)).toHaveLength(2);
    expect(html.match(/checked=""/g)).toHaveLength(1);
    expect(html).toContain('Delete');
    expect(html).toContain('Component name');
    expect(html).toContain('aria-label="Delete component"');
  });

  it('node view says when there are no requirements', () => {
    const html = render({ kind: 'node', id: 'a' }, { ...base, requirements: [] });
    expect(html).toContain('No requirements in this design');
  });

  it('subnet shows subnet type; vpc does not', () => {
    expect(render({ kind: 'node', id: 'sub' })).toContain('Subnet type');
    const vpc = render({ kind: 'node', id: 'vpc' });
    expect(vpc).not.toContain('Subnet type');
    expect(vpc).toContain('aria-label="Delete container"');
  });

  it('unknown id renders nothing', () => {
    expect(render({ kind: 'edge', id: 'nope' })).toBe('');
    expect(render({ kind: 'node', id: 'nope' })).toBe('');
  });

  it('component shows its catalog settings, each with a control and no Add step', () => {
    const html = render({ kind: 'node', id: 't' }, withSettings);
    expect(html).toContain('Settings');
    expect(html).toMatch(/<select[^>]*aria-label="DynamoDB encryption at rest"/);
    expect(html).toContain('<option value="">Not set</option>');
    expect(html).toContain('<option value="KMS" selected="">KMS</option>');
    expect(html).toContain('<option value="AWS-managed">AWS-managed</option>');
    // Free text: an empty field right away; clearing it removes the setting.
    expect(html).toMatch(/<input[^>]*aria-label="DynamoDB global tables"/);
    expect(html).not.toContain('aria-label="Add DynamoDB');
    expect(html).not.toContain('aria-label="Remove DynamoDB');
    expect(html).toMatch(
      /href="https:\/\/docs.aws.amazon.com\/amazondynamodb\/latest\/developerguide\/EncryptionAtRest.html"[^>]*aria-label="DynamoDB encryption at rest documentation"/,
    );
  });

  it('an unset choice shows Not set', () => {
    const p: Project = { ...withSettings, nodes: [svcNode('k', 'aws.dynamodb')] };
    expect(render({ kind: 'node', id: 'k' }, p)).toContain(
      '<option value="" selected="">Not set</option>',
    );
  });

  it('a setting with a single allowed value is a switch', () => {
    const access = awsCatalog.features.find((f) => f.configKey === 'originAccess')!;
    const p = (on: boolean): Project => ({
      ...withSettings,
      nodes: [svcNode('cf', 'aws.cloudfront'), svcNode('s3', 'aws.s3')],
      edges: [
        {
          id: 'o',
          source: 'cf',
          target: 's3',
          kind: 'origin',
          requirementIds: [],
          ...(on ? { configuration: { originAccess: 'OAC' } } : {}),
        },
      ],
    });
    const off = render({ kind: 'edge', id: 'o' }, p(false));
    // The switch input, found by its accessible name without building a regex from catalog text.
    const input = off
      .split('<input')
      .find((tag) => tag.includes(`aria-label="${access.displayName}"`));
    expect(input).toContain('type="checkbox"');
    expect(input).toContain('role="switch"');
    expect(off).not.toMatch(/role="switch"[^>]*checked=""/);
    expect(render({ kind: 'edge', id: 'o' }, p(true))).toMatch(/role="switch"[^>]*checked=""/);
  });

  it('Delete is marked as destructive', () => {
    const html = render({ kind: 'node', id: 't' }, withSettings);
    expect(html).toMatch(/class="btn btn-danger"[^>]*aria-label="Delete component"/);
  });

  it('connector shows settings from both ends', () => {
    const html = render({ kind: 'edge', id: 'e2' }, withSettings);
    expect(html).toContain('aria-label="SQS dead-letter queue"');
    expect(html).toContain('aria-label="Lambda on-failure destination"');
  });

  it('unknown keys are listed and removable', () => {
    const html = render({ kind: 'node', id: 'fn' }, withSettings);
    expect(html).toContain('Not in catalog');
    expect(html).toContain('legacyFlag = true');
    expect(html).toContain('aria-label="Remove legacyFlag"');
  });

  it('disabled editor disables settings', () => {
    const html = render({ kind: 'node', id: 't' }, withSettings, true);
    expect(html).toMatch(/<select[^>]*aria-label="DynamoDB encryption at rest"[^>]*disabled=""/);
    expect(html).toMatch(/<input[^>]*aria-label="DynamoDB global tables"[^>]*disabled=""/);
  });

  it('container shows no settings', () => {
    expect(render({ kind: 'node', id: 'sub' })).not.toContain('Settings');
  });

  it('a value outside the fixed choices is shown as it is, not as the first choice', () => {
    const p: Project = {
      ...withSettings,
      nodes: [svcNode('k', 'aws.dynamodb', { encryption: 'aws:kms' })],
    };
    const html = render({ kind: 'node', id: 'k' }, p);
    expect(html).toContain(
      '<option value="aws:kms" selected="">aws:kms (not a catalog value)</option>',
    );
    expect(html).toContain('<option value="KMS">KMS</option>');
  });

  it('free-text settings show the catalog example as placeholder', () => {
    const p: Project = { ...withSettings, nodes: [svcNode('k', 'aws.dynamodb', { backup: 'x' })] };
    expect(render({ kind: 'node', id: 'k' }, p)).toMatch(
      /<input[^>]*aria-label="DynamoDB point-in-time recovery \(PITR\)"[^>]*placeholder="PITR"/,
    );
  });

  it('labels the advice of the selected element "Advice" and its checks "Check"', () => {
    const cited = { requirementIds: ['r1'], nodeIds: ['a'], edgeIds: [], containerIds: [] };
    const advice = Advice.parse({
      id: 'x1',
      area: 'cost',
      title: 'Alpha is oversized',
      noticed: 'n',
      whyHere: 'w',
      action: 'a',
      ...cited,
      basisHash: basisHash(base, cited),
    });
    const p: Project = {
      ...base,
      secondOpinions: [
        {
          id: 'o1',
          createdAt: '2026-12-10T10:00:00.000Z',
          model: 'sonnet',
          contentHash: 'h',
          questionsAsked: [],
          advice: [advice],
        },
      ],
    };
    const finding: Finding = {
      id: 'f1',
      ruleId: 'VR-007',
      severity: 'warning',
      class: 'rule',
      explanation: 'Nothing monitors Alpha',
      nodeIds: ['a'],
      edgeIds: [],
      containerIds: [],
      requirementIds: [],
      evidence: [],
      producerVersion: 'test',
    };
    const html = render({ kind: 'node', id: 'a' }, p, false, [finding]);
    expect(html).toContain('>Advice<');
    expect(html).toContain('Alpha is oversized');
    expect(html).toContain('>Check<');
    expect(html).toContain('VR-007: Nothing monitors Alpha');
    const demo = renderToStaticMarkup(
      <Details
        project={p}
        selection={{ kind: 'node', id: 'a' }}
        disabled={false}
        findings={[finding]}
        showAdvice={false}
        onEdit={vi.fn()}
      />,
    );
    expect(demo).not.toContain('Alpha is oversized');
    expect(demo).toContain('VR-007: Nothing monitors Alpha');
    const other = render({ kind: 'node', id: 'b' }, p, false, [finding]);
    expect(other).not.toContain('Alpha is oversized');
    expect(other).not.toContain('VR-007');
  });
});
