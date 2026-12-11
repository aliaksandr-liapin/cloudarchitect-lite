import { awsCatalog } from '@cloudarchitect/catalog';
import { Project } from '@cloudarchitect/domain';
import { describe, expect, it } from 'vitest';
import { toMermaid } from './mermaid';

const pos = { x: 0, y: 0 };
const svc = awsCatalog.services[0]!;

function project(parts: Record<string, unknown>): Project {
  return Project.parse({
    schemaVersion: '1.5.0',
    projectId: 'p',
    name: 'P',
    revision: 0,
    providerContext: ['aws'],
    catalogSnapshot: { aws: awsCatalog.manifest.catalogVersion },
    iconPackSnapshot: {},
    requirements: [],
    containers: [],
    nodes: [],
    edges: [],
    ...parts,
  });
}
const node = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  provider: 'aws',
  serviceId: svc.id,
  label: id,
  requirementIds: [],
  position: pos,
  ...extra,
});
const edge = (id: string, source: string, target: string, extra: Record<string, unknown> = {}) => ({
  id,
  source,
  target,
  kind: 'invoke',
  requirementIds: [],
  ...extra,
});

describe('toMermaid', () => {
  it('nests subgraphs as containers are nested', () => {
    const p = project({
      containers: [
        { id: 'cloud', kind: 'aws-cloud', label: 'AWS Cloud' },
        { id: 'reg', kind: 'region', parentId: 'cloud', label: 'eu-west-1' },
      ],
      nodes: [node('fn', { containerId: 'reg', label: 'Handler' })],
    });
    const lines = toMermaid(p, awsCatalog).split('\n');
    expect(lines[0]).toBe('flowchart LR');
    expect(lines).toContain('  subgraph n_cloud["AWS Cloud"]');
    expect(lines).toContain('    subgraph n_reg["eu-west-1"]');
    expect(lines).toContain(`      n_fn["Handler<br/>${svc.displayName}"]`);
    expect(lines.filter((l) => l.trim() === 'end')).toHaveLength(2);
  });

  it('puts external actors outside all subgraphs', () => {
    const p = project({
      containers: [{ id: 'cloud', kind: 'aws-cloud', label: 'Cloud' }],
      nodes: [
        node('fn', { containerId: 'cloud' }),
        node('u', { serviceId: undefined, external: { kind: 'user', name: 'Visitor' } }),
      ],
    });
    const lines = toMermaid(p, awsCatalog).split('\n');
    const endAt = lines.findIndex((l) => l.trim() === 'end');
    const userAt = lines.findIndex((l) => l.includes('n_u['));
    expect(userAt).toBeGreaterThan(endAt);
    expect(lines[userAt]).toBe('  n_u["u<br/>Visitor"]');
  });

  it('labels edges with label, else protocol, else none', () => {
    const p = project({
      nodes: [node('a'), node('b'), node('c'), node('d')],
      edges: [
        edge('e1', 'a', 'b', { label: 'reads', protocol: 'HTTPS' }),
        edge('e2', 'b', 'c', { protocol: 'HTTPS' }),
        edge('e3', 'c', 'd'),
      ],
    });
    const text = toMermaid(p, awsCatalog);
    expect(text).toContain('n_a -->|reads| n_b');
    expect(text).toContain('n_b -->|HTTPS| n_c');
    expect(text).toContain('n_c --> n_d');
  });

  it('deduplicates ids that collapse to the same name', () => {
    const p = project({ nodes: [node('a-b'), node('a.b')] });
    const text = toMermaid(p, awsCatalog);
    expect(text).toContain('n_a_b[');
    expect(text).toContain('n_a_b_2[');
  });

  it('escapes labels and ids that would break Mermaid', () => {
    const nasty = 'Say "hi" [x] | y # z ; w\nnext (a) {b}';
    const p = project({
      containers: [{ id: 'c.1', kind: 'group', label: nasty }],
      nodes: [node('a-b.c', { label: nasty, containerId: 'c.1' }), node('d', { label: nasty })],
      edges: [edge('e', 'a-b.c', 'd', { label: nasty })],
    });
    const text = toMermaid(p, awsCatalog);
    const escaped = 'Say #quot;hi#quot; #91;x#93; #124; y #35; z #59; w next #40;a#41; #123;b#125;';
    expect(text).toContain(`subgraph n_c_1["${escaped}"]`);
    expect(text).toContain(`n_a_b_c["${escaped}<br/>${svc.displayName}"]`);
    expect(text).toContain(`n_a_b_c -->|${escaped}| n_d`);
    // Whatever the text, every line is one statement: no raw newline, quote, bracket or bar inside.
    for (const l of text.split('\n').filter((l) => l.includes('["')))
      expect(l.match(/\["(.*)"\]/)![1]!).not.toMatch(/["[\]|\n]/);
  });
});
