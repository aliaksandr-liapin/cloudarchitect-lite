import type { ArchEdge, ArchNode, Container, Project } from '@cloudarchitect/domain';
import type { Edge, Node } from '@xyflow/react';
import type { ElkExtendedEdge, ElkNode } from 'elkjs/lib/elk-api.js';

/** Size `applyLayout` gives every service node. */
export const NODE_SIZE = { width: 220, height: 72 };
/** Size of a node saved before nodes stored a size, so old positions don't overlap. */
export const LEGACY_NODE_SIZE = { width: 168, height: 64 };
export const MIN_NODE_SIZE = { width: 160, height: 56 };
export const MIN_CONTAINER_SIZE = { width: 160, height: 80 };
export const CONTAINER_PAD = { top: 40, left: 16, right: 16, bottom: 16 };
const CONTAINER_PADDING = `[top=${CONTAINER_PAD.top},left=${CONTAINER_PAD.left},bottom=${CONTAINER_PAD.bottom},right=${CONTAINER_PAD.right}]`;

/** An ELK edge route in absolute flow coordinates: start, bend points, end, plus the label box. */
export type EdgeRoute = {
  points: { x: number; y: number }[];
  label?: { x: number; y: number; width: number; height: number };
};
/** Routes from one layout pass, keyed by edge id. Kept in memory only. */
export type Routes = ReadonlyMap<string, EdgeRoute>;

const LABEL_MAX_WIDTH = 160;
/** Estimated label box: 7 px per character, wrapping at 160 px over at most 2 lines of 16 px, plus 4 px. */
export function labelSize(text: string): { width: number; height: number } {
  const raw = text.length * 7;
  const lines = Math.min(2, Math.max(1, Math.ceil(raw / LABEL_MAX_WIDTH)));
  return { width: Math.min(LABEL_MAX_WIDTH, raw), height: lines * 16 + 4 };
}

/** The label text shown on an edge, shared by layout and rendering. */
const edgeLabel = (e: ArchEdge) => e.label ?? (e.kind === 'other' ? undefined : e.kind);

export type ServiceNodeData = {
  node: ArchNode;
  displayName: string;
  variant: 'service' | 'unresolved' | 'external';
};
export type ContainerNodeData = { container: Container };

/**
 * `load` once, sharing the result; a failed load is forgotten, so the next call tries again
 * (a chunk that failed on a flaky connection would otherwise break layout until a reload).
 */
export function cacheUntilRejected<T>(load: () => Promise<T>): () => Promise<T> {
  let cached: Promise<T> | undefined;
  return () => {
    if (!cached) {
      const attempt = load();
      cached = attempt;
      attempt.catch(() => {
        if (cached === attempt) cached = undefined;
      });
    }
    return cached;
  };
}

/** The layout engine could not run (usually: its ~1.5 MB chunk did not load). */
export class LayoutError extends Error {
  constructor(
    message = 'Could not lay out the diagram: the layout engine did not load. Check your connection, then try again or reload the page.',
  ) {
    super(message);
    this.name = 'LayoutError';
  }
}

/** ELK is ~1.5 MB, so it is loaded on first layout instead of blocking first paint. TODO(E1): run in a Web Worker. */
const getElk = cacheUntilRejected(() =>
  import('elkjs/lib/elk.bundled.js').then(
    ({ default: ELK }) => new ELK(),
    () => {
      throw new LayoutError();
    },
  ),
);

/** Builds the ELK hierarchy: containers become compound nodes so nested layout follows the container model (FR-019). */
export function toElkGraph(project: Project): ElkNode {
  const children = new Map<string | undefined, ElkNode[]>();
  const push = (parent: string | undefined, n: ElkNode) =>
    children.set(parent, [...(children.get(parent) ?? []), n]);

  for (const c of project.containers) {
    push(c.parentId, { id: c.id, layoutOptions: { 'elk.padding': CONTAINER_PADDING } });
  }
  // Auto layout resets hand-made sizes, so every node is laid out at the default size.
  for (const n of project.nodes) push(n.containerId, { id: n.id, ...NODE_SIZE });

  const attach = (n: ElkNode): ElkNode => ({
    ...n,
    children: (children.get(n.id) ?? []).map(attach),
  });

  return {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'RIGHT',
      'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
      'elk.edgeRouting': 'ORTHOGONAL',
      'elk.json.edgeCoords': 'ROOT',
      'elk.edgeLabels.placement': 'CENTER',
      'elk.spacing.nodeNode': '48',
      'elk.layered.spacing.nodeNodeBetweenLayers': '96',
      'elk.spacing.edgeNode': '24',
      'elk.spacing.edgeEdge': '16',
      'elk.spacing.edgeLabel': '8',
      'elk.layered.spacing.edgeNodeBetweenLayers': '24',
    },
    children: (children.get(undefined) ?? []).map(attach),
    edges: project.edges.map((e) => {
      const text = edgeLabel(e);
      return {
        id: e.id,
        sources: [e.source],
        targets: [e.target],
        ...(text ? { labels: [{ text, ...labelSize(text) }] } : {}),
      };
    }),
  };
}

/** A project needs auto-layout when it has never been laid out (containers without sizes). */
export const needsLayout = (p: Project) => p.containers.some((c) => !c.size || !c.position);

/**
 * Outside actors at the top level that only receive connectors, all from nodes inside containers
 * (a called identity provider or payments API). ELK would put such a sink after the whole AWS
 * container, far from its caller (#85), so they are placed by `placeCalledActors` instead.
 */
function calledActors(project: Project): Set<string> {
  const byId = new Map(project.nodes.map((n) => [n.id, n]));
  const called = new Set<string>();
  for (const n of project.nodes) {
    if (!n.external || n.containerId) continue;
    const incoming = project.edges.filter((e) => e.target === n.id);
    if (!incoming.length || project.edges.some((e) => e.source === n.id)) continue;
    if (incoming.every((e) => byId.get(e.source)?.containerId)) called.add(n.id);
  }
  return called;
}

/** Room between the container and a called actor: enough for a two-line label. */
const ACTOR_DROP = 96;
/** Distance from the caller's right side to the connector's vertical run: middle of the gap between layers. */
const LANE_OFFSET = 48;

type Rect = { x: number; y: number; width: number; height: number };
const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/**
 * Places each called actor just below the top-level container that holds its first caller, under
 * the gap to the right of that caller, and routes each connector to it: out of the caller's right
 * side, down that gap and into the actor's top. A gap that another box blocks is tried on the
 * caller's left instead; if both are blocked the connector gets no route and is drawn as a
 * smoothstep. `boxes` gains the actors' boxes; `routes` gains their connectors.
 */
function placeCalledActors(
  project: Project,
  actors: Set<string>,
  boxes: Map<string, ElkNode>,
  routes: Map<string, EdgeRoute>,
) {
  const parentOf = new Map<string, string | undefined>([
    ...project.containers.map((c) => [c.id, c.parentId] as const),
    ...project.nodes.map((n) => [n.id, n.containerId] as const),
  ]);
  const abs = (id: string): Rect => {
    const b = boxes.get(id);
    let x = b?.x ?? 0;
    let y = b?.y ?? 0;
    for (let p = parentOf.get(id); p; p = parentOf.get(p)) {
      x += boxes.get(p)?.x ?? 0;
      y += boxes.get(p)?.y ?? 0;
    }
    return { x, y, width: b?.width ?? 0, height: b?.height ?? 0 };
  };
  const topLevel = (id: string) => {
    let top = id;
    for (let p = parentOf.get(id); p; p = parentOf.get(p)) top = p;
    return top;
  };
  const obstacles = new Map(
    project.nodes.filter((n) => !actors.has(n.id)).map((n) => [n.id, abs(n.id)] as const),
  );
  const topLevelBoxes = [
    ...project.containers.filter((c) => !c.parentId).map((c) => abs(c.id)),
    ...project.nodes.filter((n) => !n.containerId && !actors.has(n.id)).map((n) => abs(n.id)),
  ];
  const placed: Rect[] = [];
  /** A vertical run at x from y1 to y2 that passes through no box except the caller's own. */
  const clear = (x: number, y1: number, y2: number, callerId: string) =>
    [...obstacles].every(
      ([id, r]) =>
        id === callerId ||
        !(
          x > r.x &&
          x < r.x + r.width &&
          Math.max(y1, y2) > r.y &&
          Math.min(y1, y2) < r.y + r.height
        ),
    );

  for (const actorId of actors) {
    const incoming = project.edges.filter((e) => e.target === actorId);
    const first = abs(incoming[0]!.source);
    const container = abs(topLevel(incoming[0]!.source));
    const y = container.y + container.height + ACTOR_DROP;
    const rect: Rect = {
      x: first.x + first.width + LANE_OFFSET - NODE_SIZE.width / 2,
      y,
      ...NODE_SIZE,
    };
    while ([...topLevelBoxes, ...placed].some((r) => overlaps(rect, r)))
      rect.x =
        Math.max(
          ...[...topLevelBoxes, ...placed]
            .filter((r) => overlaps(rect, r))
            .map((r) => r.x + r.width),
        ) + 48;
    placed.push({ ...rect });
    boxes.set(actorId, { id: actorId, ...rect });

    const cx = rect.x + rect.width / 2;
    for (const e of incoming) {
      const from = abs(e.source);
      const midY = from.y + from.height / 2;
      const turnY = rect.y - 24;
      const lanes = [
        { side: from.x + from.width, x: from.x + from.width + LANE_OFFSET },
        { side: from.x, x: from.x - LANE_OFFSET },
      ];
      const lane = lanes.find(
        (l) => clear(l.x, midY, turnY, e.source) && clear(cx, turnY, rect.y, e.source),
      );
      if (!lane) {
        routes.delete(e.id);
        continue;
      }
      const points = [
        { x: lane.side, y: midY },
        { x: lane.x, y: midY },
        ...(lane.x === cx
          ? []
          : [
              { x: lane.x, y: turnY },
              { x: cx, y: turnY },
            ]),
        { x: cx, y: rect.y },
      ];
      const text = edgeLabel(e);
      const size = text ? labelSize(text) : undefined;
      routes.set(e.id, {
        points,
        ...(size
          ? {
              label: {
                x: lane.x - size.width / 2,
                y: container.y + container.height + (ACTOR_DROP - 24 - size.height) / 2,
                ...size,
              },
            }
          : {}),
      });
    }
  }
}

/** One ELK pass over the project: every box (relative to its parent) and every edge route. */
async function runElk(project: Project): Promise<{ boxes: Map<string, ElkNode>; routes: Routes }> {
  const actors = calledActors(project);
  const laid = await (
    await getElk()
  ).layout(
    toElkGraph({
      ...project,
      nodes: project.nodes.filter((n) => !actors.has(n.id)),
      edges: project.edges.filter((e) => !actors.has(e.target)),
    }),
  );
  const boxes = new Map<string, ElkNode>();
  const elkEdges: ElkExtendedEdge[] = [...(laid.edges ?? [])];
  const visit = (n: ElkNode) => {
    boxes.set(n.id, n);
    elkEdges.push(...(n.edges ?? []));
    n.children?.forEach(visit);
  };
  laid.children?.forEach(visit);

  const routes = new Map<string, EdgeRoute>();
  for (const e of elkEdges) {
    const s = e.sections?.[0];
    if (!s) continue;
    const l = e.labels?.[0];
    routes.set(e.id, {
      points: [s.startPoint, ...(s.bendPoints ?? []), s.endPoint].map(({ x, y }) => ({ x, y })),
      // No label box without ELK coordinates: the edge then falls back to the smoothstep label position.
      ...(l && l.x !== undefined && l.y !== undefined
        ? { label: { x: l.x, y: l.y, width: l.width ?? 0, height: l.height ?? 0 } }
        : {}),
    });
  }
  placeCalledActors(project, actors, boxes, routes);
  return { boxes, routes };
}

/**
 * Runs ELK and writes positions (relative to the parent container), node sizes and container sizes back
 * into the project, and returns each edge's route in absolute coordinates (`edgeCoords: ROOT`).
 * Only called on first load or when the user asks for auto-layout, so manual positions are never lost (FR-006).
 */
export async function applyLayout(project: Project): Promise<{ project: Project; routes: Routes }> {
  const { boxes, routes } = await runElk(project);
  const pos = (id: string) => ({ x: boxes.get(id)?.x ?? 0, y: boxes.get(id)?.y ?? 0 });
  return {
    project: {
      ...project,
      containers: project.containers.map((c) => ({
        ...c,
        position: pos(c.id),
        size: { width: boxes.get(c.id)?.width ?? 200, height: boxes.get(c.id)?.height ?? 120 },
      })),
      nodes: project.nodes.map((n) => ({ ...n, position: pos(n.id), size: { ...NODE_SIZE } })),
    },
    routes,
  };
}

/**
 * Routes are not persisted. After a reload, Import or Restore this lays the stored project out again
 * in memory and keeps a route only where both endpoints and all their ancestor containers sit exactly
 * where that layout puts them, so the route still fits. Nothing in the project is changed.
 */
export async function recoverRoutes(project: Project): Promise<Routes> {
  const { boxes, routes } = await runElk(project);
  const same = (a: number | undefined, b: number | undefined) =>
    a !== undefined && b !== undefined && Math.abs(a - b) <= 0.5;
  const fits = (
    id: string,
    position?: { x: number; y: number },
    size?: { width: number; height: number },
  ) => {
    const box = boxes.get(id);
    return (
      !!box &&
      !!position &&
      !!size &&
      same(box.x, position.x) &&
      same(box.y, position.y) &&
      same(box.width, size.width) &&
      same(box.height, size.height)
    );
  };
  const containers = new Map(project.containers.map((c) => [c.id, c]));
  const nodes = new Map(project.nodes.map((n) => [n.id, n]));
  const unchanged = (nodeId: string) => {
    const n = nodes.get(nodeId);
    if (!n || !fits(n.id, n.position, n.size ?? LEGACY_NODE_SIZE)) return false;
    const seen = new Set<string>();
    for (let id = n.containerId; id && !seen.has(id); id = containers.get(id)?.parentId) {
      seen.add(id);
      const c = containers.get(id);
      if (!c || !fits(c.id, c.position, c.size)) return false;
    }
    return true;
  };
  const kept = new Map<string, EdgeRoute>();
  for (const e of project.edges) {
    const route = routes.get(e.id);
    if (route && unchanged(e.source) && unchanged(e.target)) kept.set(e.id, route);
  }
  return kept;
}

/** Whether `containerId` is `ancestor` or sits (at any depth) inside it. */
const within = (project: Project, containerId: string | undefined, ancestor: string) => {
  const seen = new Set<string>();
  for (
    let id = containerId;
    id && !seen.has(id);
    id = project.containers.find((c) => c.id === id)?.parentId
  ) {
    if (id === ancestor) return true;
    seen.add(id);
  }
  return false;
};

/**
 * Drops the routes a hand move or resize made stale: edges whose source or target changed, or whose
 * endpoint sits (at any depth) inside a changed container.
 */
export function dropRoutes(
  routes: Routes,
  project: Project,
  changedIds: readonly string[],
): Routes {
  const changed = new Set(changedIds);
  const containerOf = new Map(project.nodes.map((n) => [n.id, n.containerId]));
  const stale = (nodeId: string) =>
    changed.has(nodeId) || changedIds.some((c) => within(project, containerOf.get(nodeId), c));
  const kept = new Map(routes);
  for (const e of project.edges) if (stale(e.source) || stale(e.target)) kept.delete(e.id);
  return kept;
}

/** Boxes of a container's direct children, relative to the container. */
const childBoxes = (project: Project, containerId: string) => [
  ...project.nodes
    .filter((n) => n.containerId === containerId)
    .map((n) => ({ ...n.position, ...(n.size ?? LEGACY_NODE_SIZE) })),
  ...project.containers
    .filter((c) => c.parentId === containerId && c.position && c.size)
    .map((c) => ({ ...c.position!, ...c.size! })),
];

/** Smallest size a container can be resized to: its direct children's bounding box plus padding. */
export function containerMinSize(
  project: Project,
  containerId: string,
): { width: number; height: number } {
  const boxes = childBoxes(project, containerId);
  const right = Math.max(0, ...boxes.map((b) => b.x + b.width)) + CONTAINER_PAD.right;
  const bottom = Math.max(0, ...boxes.map((b) => b.y + b.height)) + CONTAINER_PAD.bottom;
  return {
    width: Math.max(MIN_CONTAINER_SIZE.width, right),
    height: Math.max(MIN_CONTAINER_SIZE.height, bottom),
  };
}

/**
 * Whether a proposed container box (`rect`, in its parent's coordinates) still holds its direct
 * children plus the padding. Left and top handles move the origin, so children are measured from the
 * new origin. A child already closer to an edge than the padding only bounds that edge where it is.
 */
export function fitsChildren(
  project: Project,
  containerId: string,
  rect: { x: number; y: number; width: number; height: number },
): boolean {
  const container = project.containers.find((c) => c.id === containerId);
  const old = container?.position ?? { x: 0, y: 0 };
  const size = container?.size ?? { width: rect.width, height: rect.height };
  const boxes = childBoxes(project, containerId);
  if (!boxes.length) return true;
  const left = Math.min(...boxes.map((b) => b.x));
  const top = Math.min(...boxes.map((b) => b.y));
  const right = Math.max(...boxes.map((b) => b.x + b.width));
  const bottom = Math.max(...boxes.map((b) => b.y + b.height));
  const dx = rect.x - old.x;
  const dy = rect.y - old.y;
  return (
    left - dx >= Math.min(CONTAINER_PAD.left, left) &&
    top - dy >= Math.min(CONTAINER_PAD.top, top) &&
    rect.width - (right - dx) >= Math.min(CONTAINER_PAD.right, size.width - right) &&
    rect.height - (bottom - dy) >= Math.min(CONTAINER_PAD.bottom, size.height - bottom)
  );
}

/**
 * Carries React Flow state over a full node replacement (a commit): the selection, and the
 * measured size of every node whose size did not change. React Flow hides a node until it is
 * measured, and the browser reports an element's size only when it changes, so a same-size node
 * whose measurement is dropped can stay hidden (seen after Restore and Import under CPU load).
 */
export function keepFlowState(current: Node[], next: Node[]): Node[] {
  const byId = new Map(current.map((n) => [n.id, n]));
  return next.map((n) => {
    const old = byId.get(n.id);
    if (!old) return n;
    const sameSize = old.style?.width === n.style?.width && old.style?.height === n.style?.height;
    return {
      ...n,
      ...(old.selected ? { selected: true } : {}),
      ...(sameSize && old.measured ? { measured: old.measured } : {}),
    };
  });
}

/** Carries edge selection across a commit, so a connector being edited stays selected (and in Details). */
export function keepEdgeState(current: Edge[], next: Edge[]): Edge[] {
  const selected = new Set(current.filter((e) => e.selected).map((e) => e.id));
  return next.map((e) => (selected.has(e.id) ? { ...e, selected: true } : e));
}

/** Converts stored project geometry to React Flow nodes. Parents must precede children, so containers go depth-first. */
export function toFlow(
  project: Project,
  displayName: (serviceId: string) => string,
  routes?: Routes,
): { nodes: Node[]; edges: Edge[] } {
  const nodes: Node[] = [];
  /** Containers stay inside their parent; service nodes may be dragged out (and re-parented on drop). */
  const parented = (parentId?: string, bound = false) =>
    parentId ? { parentId, ...(bound ? { extent: 'parent' as const } : {}) } : {};

  const addContainer = (c: Container) => {
    nodes.push({
      id: c.id,
      type: 'container',
      position: c.position ?? { x: 0, y: 0 },
      style: { width: c.size?.width, height: c.size?.height },
      data: { container: c } satisfies ContainerNodeData,
      ...parented(c.parentId, true),
    });
    project.containers.filter((child) => child.parentId === c.id).forEach(addContainer);
  };
  project.containers.filter((c) => !c.parentId).forEach(addContainer);

  for (const n of project.nodes) {
    nodes.push({
      id: n.id,
      type: 'service',
      position: n.position,
      style: { ...(n.size ?? LEGACY_NODE_SIZE) },
      data: {
        node: n,
        displayName: n.serviceId
          ? displayName(n.serviceId)
          : n.external
            ? `${n.external.name} · external ${n.external.kind}`
            : (n.unresolved?.name ?? n.label),
        variant: n.serviceId ? 'service' : n.external ? 'external' : 'unresolved',
      } satisfies ServiceNodeData,
      ...parented(n.containerId),
    });
  }

  const edges: Edge[] = project.edges.map((e) => ({
    id: e.id,
    source: e.source,
    target: e.target,
    type: 'routed',
    data: { route: routes?.get(e.id), label: edgeLabel(e) },
    animated: e.kind === 'event',
  }));
  return { nodes, edges };
}
