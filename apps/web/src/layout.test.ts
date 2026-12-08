import { readFileSync } from 'node:fs';
import { samples } from '@cloudarchitect/catalog';
import { migrateProject, type Project } from '@cloudarchitect/domain';
import { describe, expect, it } from 'vitest';
import {
  cacheUntilRejected,
  keepFlowState,
  keepEdgeState,
  applyLayout,
  containerMinSize,
  dropRoutes,
  fitsChildren,
  labelSize,
  needsLayout,
  recoverRoutes,
  NODE_SIZE,
  toElkGraph,
  toFlow,
} from './layout';

const project = migrateProject(samples.myblog);

type Rect = { x: number; y: number; width: number; height: number };
const intersects = (a: Rect, b: Rect) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** Absolute origin of a container, summing parent-relative positions up the chain. */
const containerOrigin = (p: Project, id: string | undefined): { x: number; y: number } => {
  const c = id ? p.containers.find((k) => k.id === id) : undefined;
  if (!c) return { x: 0, y: 0 };
  const up = containerOrigin(p, c.parentId);
  return { x: up.x + (c.position?.x ?? 0), y: up.y + (c.position?.y ?? 0) };
};

/** Whether a node or container sits (at any depth) inside the container `ancestor`. */
const isInside = (p: Project, containerId: string | undefined, ancestor: string): boolean => {
  for (let id = containerId; id; id = p.containers.find((c) => c.id === id)?.parentId)
    if (id === ancestor) return true;
  return false;
};

describe('layout', () => {
  it('nests nodes inside their containers in the ELK graph', () => {
    const root = toElkGraph(project).children!;
    const cloud = root.find((n) => n.id === 'cloud')!;
    const region = cloud.children!.find((n) => n.id === 'region')!;
    expect(cloud.children!.map((n) => n.id)).toContain('cdn');
    expect(region.children!.map((n) => n.id)).toContain('db');
  });

  it('lays out once, then keeps stored positions', async () => {
    expect(needsLayout(project)).toBe(true);
    const laid = (await applyLayout(project)).project;
    expect(needsLayout(laid)).toBe(false);
    expect(laid.containers.every((c) => c.size!.width > 0)).toBe(true);

    const moved = {
      ...laid,
      nodes: laid.nodes.map((n) => (n.id === 'db' ? { ...n, position: { x: 7, y: 9 } } : n)),
    };
    expect(toFlow(moved, (id) => id).nodes.find((n) => n.id === 'db')!.position).toEqual({
      x: 7,
      y: 9,
    });
  });

  it('service nodes can leave their container; containers stay inside their parent', () => {
    const { nodes } = toFlow(project, (id) => id);
    expect(nodes.find((n) => n.id === 'db')).toMatchObject({ parentId: 'region' });
    expect(nodes.find((n) => n.id === 'db')?.extent).toBeUndefined();
    expect(nodes.find((n) => n.id === 'region')?.extent).toBe('parent');
  });

  it('emits parents before children for React Flow', async () => {
    const { nodes } = toFlow((await applyLayout(project)).project, (id) => id);
    const index = new Map(nodes.map((n, i) => [n.id, i]));
    for (const n of nodes)
      if (n.parentId) expect(index.get(n.parentId)!).toBeLessThan(index.get(n.id)!);
  });

  it('gives every node the default size after layout', async () => {
    const laid = await applyLayout(project);
    for (const n of laid.project.nodes) expect(n.size).toEqual(NODE_SIZE);
  });

  it('renders nodes without size at the legacy size', async () => {
    const laid = (await applyLayout(project)).project;
    const legacy = {
      ...laid,
      nodes: laid.nodes.map((n) => (n.id === 'db' ? { ...n, size: undefined } : n)),
    };
    const db = toFlow(legacy, (id) => id).nodes.find((n) => n.id === 'db')!;
    expect(db.style?.width).toBe(168);
    expect(db.style?.height).toBe(64);
  });

  it('returns a route for every edge, and no label overlaps a service node', async () => {
    const { project: laid, routes } = await applyLayout(project);
    expect(routes.size).toBe(laid.edges.length);
    for (const e of laid.edges) expect(routes.get(e.id)!.points.length).toBeGreaterThanOrEqual(2);

    const nodeRects: Rect[] = laid.nodes.map((n) => {
      const o = containerOrigin(laid, n.containerId);
      return { x: o.x + n.position.x, y: o.y + n.position.y, ...n.size! };
    });
    // Routes are absolute (`edgeCoords: ROOT`): each end touches its node's summed-up rectangle.
    const rectOf = new Map(laid.nodes.map((n, i) => [n.id, nodeRects[i]!]));
    const touches = (pt: { x: number; y: number }, r: Rect) =>
      pt.x >= r.x - 1 && pt.x <= r.x + r.width + 1 && pt.y >= r.y - 1 && pt.y <= r.y + r.height + 1;
    for (const e of laid.edges) {
      const { points } = routes.get(e.id)!;
      expect(touches(points[0]!, rectOf.get(e.source)!)).toBe(true);
      expect(touches(points.at(-1)!, rectOf.get(e.target)!)).toBe(true);
    }

    const labelled = [...routes.values()].filter((r) => r.label);
    expect(labelled.length).toBeGreaterThan(0);
    for (const r of labelled)
      for (const rect of nodeRects) expect(intersects(r.label!, rect)).toBe(false);
  });

  it('labels wrap at 160 px over at most two lines', () => {
    expect(labelSize('x'.repeat(10))).toEqual({ width: 70, height: 20 });
    expect(labelSize('x'.repeat(200))).toEqual({ width: 160, height: 36 });
  });

  it('drops routes for moved endpoints and for edges inside a moved container', async () => {
    const { project: laid, routes } = await applyLayout(project);

    const afterDb = dropRoutes(routes, laid, ['db']);
    const touchesDb = laid.edges.filter((e) => e.source === 'db' || e.target === 'db');
    const other = laid.edges.find((e) => e.source !== 'db' && e.target !== 'db')!;
    expect(touchesDb.length).toBeGreaterThan(0);
    for (const e of touchesDb) expect(afterDb.has(e.id)).toBe(false);
    expect(afterDb.get(other.id)).toBe(routes.get(other.id));

    const afterRegion = dropRoutes(routes, laid, ['region']);
    const inRegion = (id: string) =>
      isInside(laid, laid.nodes.find((n) => n.id === id)?.containerId, 'region');
    const regionEdges = laid.edges.filter((e) => inRegion(e.source) || inRegion(e.target));
    expect(regionEdges.length).toBeGreaterThan(0);
    for (const e of regionEdges) expect(afterRegion.has(e.id)).toBe(false);
  });

  it('container minimum size covers its children plus padding', async () => {
    const laid = (await applyLayout(project)).project;
    const min = containerMinSize(laid, 'region');
    const children = [
      ...laid.nodes
        .filter((n) => n.containerId === 'region')
        .map((n) => ({ ...n.position, ...n.size! })),
      ...laid.containers
        .filter((c) => c.parentId === 'region')
        .map((c) => ({ ...c.position!, ...c.size! })),
    ];
    expect(children.length).toBeGreaterThan(0);
    for (const c of children) {
      expect(min.width).toBeGreaterThanOrEqual(c.x + c.width + 16);
      expect(min.height).toBeGreaterThanOrEqual(c.y + c.height + 16);
    }
  });

  it('a container resize must keep its children inside the padding', async () => {
    const laid = (await applyLayout(project)).project;
    const region = laid.containers.find((c) => c.id === 'region')!;
    const box = { ...region.position!, ...region.size! };
    expect(fitsChildren(laid, 'region', box)).toBe(true);
    // Grow from the left and top: children shift right and down inside the box.
    expect(
      fitsChildren(laid, 'region', {
        ...box,
        x: box.x - 50,
        y: box.y - 50,
        width: box.width + 50,
        height: box.height + 50,
      }),
    ).toBe(true);
    // Shrink from the top into the 40 px label band.
    expect(fitsChildren(laid, 'region', { ...box, y: box.y + 30, height: box.height - 30 })).toBe(
      false,
    );
    // Shrink from the left into the 16 px pad.
    expect(fitsChildren(laid, 'region', { ...box, x: box.x + 10, width: box.width - 10 })).toBe(
      false,
    );
    // Shrink from the right past the children.
    expect(fitsChildren(laid, 'region', { ...box, width: box.width / 4 })).toBe(false);
  });

  it('a container resize does not reject a child that was already in the padding', () => {
    const p: Project = {
      ...project,
      containers: [
        { ...project.containers[0]!, position: { x: 0, y: 0 }, size: { width: 400, height: 300 } },
      ],
    };
    const id = p.containers[0]!.id;
    p.nodes = p.nodes.map((n, i) =>
      i === 0
        ? { ...n, containerId: id, position: { x: 4, y: 10 }, size: { width: 100, height: 60 } }
        : { ...n, containerId: undefined },
    );
    p.containers[0] = { ...p.containers[0]!, parentId: undefined };
    expect(fitsChildren(p, id, { x: 0, y: 0, width: 300, height: 200 })).toBe(true);
    expect(fitsChildren(p, id, { x: 2, y: 0, width: 398, height: 300 })).toBe(false);
  });

  describe('recoverRoutes', () => {
    const inside = (p: Project, nodeId: string, containerId: string) => {
      for (
        let id = p.nodes.find((n) => n.id === nodeId)?.containerId;
        id;
        id = p.containers.find((c) => c.id === id)?.parentId
      )
        if (id === containerId) return true;
      return false;
    };

    it('recovers every route of an untouched layout', async () => {
      const { project: laid, routes } = await applyLayout(project);
      const recovered = await recoverRoutes(laid);
      expect(recovered.size).toBe(laid.edges.length);
      expect(new Map(recovered)).toEqual(new Map(routes));
    });

    it('drops routes of edges touching a moved node only', async () => {
      const laid = (await applyLayout(project)).project;
      const moved = {
        ...laid,
        nodes: laid.nodes.map((n) =>
          n.id === 'db' ? { ...n, position: { x: n.position.x + 30, y: n.position.y } } : n,
        ),
      };
      const recovered = await recoverRoutes(moved);
      const touches = (e: { source: string; target: string }) =>
        e.source === 'db' || e.target === 'db';
      expect(laid.edges.some(touches)).toBe(true);
      for (const e of laid.edges.filter(touches)) expect(recovered.has(e.id)).toBe(false);
      expect(laid.edges.some((e) => !touches(e) && recovered.has(e.id))).toBe(true);
      expect(moved.nodes.find((n) => n.id === 'db')!.position.x).toBe(
        laid.nodes.find((n) => n.id === 'db')!.position.x + 30,
      );
    });

    it('drops routes of edges with an endpoint inside a resized container', async () => {
      const laid = (await applyLayout(project)).project;
      const resized = {
        ...laid,
        containers: laid.containers.map((c) =>
          c.id === 'region' ? { ...c, size: { ...c.size!, width: c.size!.width + 40 } } : c,
        ),
      };
      const recovered = await recoverRoutes(resized);
      const affected = laid.edges.filter(
        (e) => inside(laid, e.source, 'region') || inside(laid, e.target, 'region'),
      );
      expect(affected.length).toBeGreaterThan(0);
      for (const e of affected) expect(recovered.has(e.id)).toBe(false);
    });

    it('drops routes of edges touching legacy-size nodes', async () => {
      const laid = (await applyLayout(project)).project;
      const legacy = {
        ...laid,
        nodes: laid.nodes.map((n) => (n.id === 'db' ? { ...n, size: undefined } : n)),
      };
      const recovered = await recoverRoutes(legacy);
      const touches = laid.edges.filter((e) => e.source === 'db' || e.target === 'db');
      expect(touches.length).toBeGreaterThan(0);
      for (const e of touches) expect(recovered.has(e.id)).toBe(false);
      const allLegacy = { ...laid, nodes: laid.nodes.map((n) => ({ ...n, size: undefined })) };
      expect((await recoverRoutes(allLegacy)).size).toBe(0);
    });
  });
});

describe('outside actors that only receive connectors (#85)', () => {
  const saas = migrateProject(
    JSON.parse(
      readFileSync(new URL('../../../docs/examples/saas-containers.json', import.meta.url), 'utf8'),
    ),
  );
  const base = { requirementIds: [], position: { x: 0, y: 0 } };
  const svc = (id: string, serviceId: string) => ({
    ...base,
    id,
    provider: 'aws',
    label: id,
    purpose: id,
    rationale: id,
    serviceId,
    containerId: 'region',
  });
  const actor = (id: string, kind: 'user' | 'third-party') => ({
    ...base,
    id,
    provider: 'aws',
    label: id,
    purpose: id,
    rationale: id,
    external: { kind, name: id },
  });
  const edge = (id: string, source: string, target: string, label: string) => ({
    id,
    source,
    target,
    kind: 'invoke',
    label,
    requirementIds: [],
  });
  /** The camera-club design from #85: Cognito federates to Google, an actor that only receives. */
  const camera = migrateProject({
    ...saas,
    containers: [
      { id: 'cloud', kind: 'aws-cloud', label: 'AWS Cloud' },
      { id: 'region', kind: 'region', parentId: 'cloud', label: 'us-east-1' },
    ],
    nodes: [
      actor('members', 'user'),
      svc('cdn', 'aws.cloudfront'),
      svc('site', 'aws.s3'),
      svc('api', 'aws.apigateway'),
      svc('auth', 'aws.cognito'),
      svc('handlers', 'aws.lambda'),
      svc('photos', 'aws.s3'),
      svc('thumbs', 'aws.lambda'),
      svc('db', 'aws.dynamodb'),
      actor('google', 'third-party'),
    ],
    edges: [
      edge('e1', 'members', 'cdn', 'browse'),
      edge('e2', 'cdn', 'site', 'origin'),
      edge('e3', 'members', 'api', 'API calls'),
      edge('e4', 'members', 'auth', 'sign in'),
      edge('e5', 'api', 'auth', 'validate token'),
      edge('e6', 'api', 'handlers', 'invoke'),
      edge('e7', 'handlers', 'db', 'comments'),
      edge('e8', 'handlers', 'photos', 'presigned upload URL'),
      edge('e9', 'photos', 'thumbs', 'ObjectCreated'),
      edge('e10', 'thumbs', 'photos', 'thumbnails'),
      edge('e11', 'auth', 'google', 'Federate Google authentication'),
    ],
  });

  const absRect = (p: Project, id: string): Rect => {
    const n = p.nodes.find((k) => k.id === id);
    if (n) {
      const o = containerOrigin(p, n.containerId);
      return { x: o.x + n.position.x, y: o.y + n.position.y, ...n.size! };
    }
    const c = p.containers.find((k) => k.id === id)!;
    const o = containerOrigin(p, c.parentId);
    return { x: o.x + c.position!.x, y: o.y + c.position!.y, ...c.size! };
  };
  const center = (r: Rect) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
  /** Whether the segment a→b (axis-aligned) passes through the inside of rect r. */
  const crosses = (a: { x: number; y: number }, b: { x: number; y: number }, r: Rect) =>
    Math.max(a.x, b.x) > r.x + 1 &&
    Math.min(a.x, b.x) < r.x + r.width - 1 &&
    Math.max(a.y, b.y) > r.y + 1 &&
    Math.min(a.y, b.y) < r.y + r.height - 1;

  it('puts Google sign-in next to Member authentication, outside the AWS container', async () => {
    const { project: laid } = await applyLayout(camera);
    const google = absRect(laid, 'google');
    const auth = absRect(laid, 'auth');
    const cloud = absRect(laid, 'cloud');
    expect(google.y).toBeGreaterThanOrEqual(cloud.y + cloud.height);
    expect(Math.abs(center(google).x - center(auth).x)).toBeLessThanOrEqual(NODE_SIZE.width);
    for (const n of laid.nodes)
      if (n.id !== 'google') expect(intersects(google, absRect(laid, n.id))).toBe(false);
  });

  it('routes each connector to such an actor orthogonally, around every other component', async () => {
    for (const p of [camera, saas]) {
      const { project: laid, routes } = await applyLayout(p);
      const into = laid.edges.filter((e) => e.target === 'google' || e.target === 'payments');
      expect(into.length).toBeGreaterThan(0);
      for (const e of into) {
        const { points, label } = routes.get(e.id)!;
        for (let i = 1; i < points.length; i++) {
          const [a, b] = [points[i - 1]!, points[i]!];
          expect(a.x === b.x || a.y === b.y).toBe(true);
          for (const n of laid.nodes)
            if (n.id !== e.source && n.id !== e.target)
              expect(crosses(a, b, absRect(laid, n.id)), `${e.id} crosses ${n.id}`).toBe(false);
        }
        const end = absRect(laid, e.target);
        expect(points.at(-1)!.y).toBeCloseTo(end.y);
        if (label)
          for (const n of laid.nodes) expect(intersects(label, absRect(laid, n.id))).toBe(false);
      }
    }
  });

  it('keeps the payments API close to the services that call it', async () => {
    const { project: laid } = await applyLayout(saas);
    const payments = center(absRect(laid, 'payments'));
    const callers = laid.edges.filter((e) => e.target === 'payments').map((e) => e.source);
    const nearest = Math.min(
      ...callers.map((id) => Math.abs(center(absRect(laid, id)).x - payments.x)),
    );
    expect(nearest).toBeLessThanOrEqual(NODE_SIZE.width);
  });

  it('recovers the same routes after a reload', async () => {
    const { project: laid, routes } = await applyLayout(camera);
    const recovered = await recoverRoutes(laid);
    expect(recovered.get('e11')).toEqual(routes.get('e11'));
  });
});

describe('keepFlowState', () => {
  const node = (id: string, width: number, extra: object = {}) => ({
    id,
    position: { x: 0, y: 0 },
    data: {},
    style: { width, height: 72 },
    ...extra,
  });

  it('keeps the measured size of a node whose size did not change', () => {
    // React Flow hides a node until it is measured, and a same-size element is never re-measured.
    const current = [node('a', 220, { measured: { width: 220, height: 72 } })];
    expect(keepFlowState(current, [node('a', 220)])[0]?.measured).toEqual({
      width: 220,
      height: 72,
    });
  });

  it('drops the measured size when the node was resized', () => {
    const current = [node('a', 220, { measured: { width: 220, height: 72 } })];
    expect(keepFlowState(current, [node('a', 300)])[0]?.measured).toBeUndefined();
  });

  it('keeps the selection and leaves new nodes untouched', () => {
    const current = [node('a', 220, { selected: true })];
    const next = keepFlowState(current, [node('a', 220), node('b', 220)]);
    expect(next.map((n) => [n.id, n.selected, n.measured])).toEqual([
      ['a', true, undefined],
      ['b', undefined, undefined],
    ]);
  });
});

describe('keepEdgeState', () => {
  const edge = (id: string, extra: object = {}) => ({ id, source: 'a', target: 'b', ...extra });

  it('keeps the selection of edges that survive and leaves new ones untouched', () => {
    const current = [edge('e1', { selected: true }), edge('e2'), edge('gone', { selected: true })];
    const next = keepEdgeState(current, [edge('e1', { label: 'new' }), edge('e2'), edge('e3')]);
    expect(next.map((e) => [e.id, e.selected])).toEqual([
      ['e1', true],
      ['e2', undefined],
      ['e3', undefined],
    ]);
    expect(next[0]).toMatchObject({ label: 'new' });
  });
});

describe('cacheUntilRejected', () => {
  it('loads once while it works, and tries again after a failed load', async () => {
    let calls = 0;
    const load = cacheUntilRejected(async () => {
      calls++;
      if (calls === 1) throw new Error('chunk failed to load');
      return `elk ${calls}`;
    });
    await expect(load()).rejects.toThrow('chunk failed to load');
    expect(await load()).toBe('elk 2');
    expect(await load()).toBe('elk 2');
    expect(calls).toBe(2);
  });
});
