import type { CatalogSnapshot, Project } from '@cloudarchitect/domain';

/** Text for a quoted Mermaid label: characters the parser treats as syntax become entity codes. */
function esc(text: string): string {
  return text
    .replace(/\r?\n|\r/g, ' ')
    .replace(/[#"[\]|;<>`\\(){}]/g, (c) => `#${c === '"' ? 'quot' : c.charCodeAt(0)};`);
}

/** The project as a Mermaid flowchart: a subgraph per container, external actors outside all of them. */
export function toMermaid(p: Project, catalog: CatalogSnapshot): string {
  const used = new Set<string>();
  const ids = new Map<string, string>();
  const idOf = (raw: string, scope: string): string => {
    const key = `${scope}:${raw}`;
    const known = ids.get(key);
    if (known) return known;
    const base = `n_${raw.replace(/[^A-Za-z0-9_]/g, '_')}`;
    let id = base;
    for (let i = 2; used.has(id); i++) id = `${base}_${i}`;
    used.add(id);
    ids.set(key, id);
    return id;
  };

  const services = new Map(catalog.services.map((s) => [s.id, s.displayName]));
  const containerIds = new Set(p.containers.map((c) => c.id));
  const lines = ['flowchart LR'];

  const nodeLine = (n: Project['nodes'][number], indent: string): string => {
    const kind = n.external
      ? n.external.name
      : n.unresolved
        ? n.unresolved.name
        : (services.get(n.serviceId) ?? n.serviceId);
    const label = n.label ? `${esc(n.label)}<br/>${esc(kind)}` : esc(kind);
    return `${indent}${idOf(n.id, 'node')}["${label}"]`;
  };

  const seen = new Set<string>();
  const emitContainer = (c: Project['containers'][number], depth: number) => {
    seen.add(c.id);
    const pad = '  '.repeat(depth + 1);
    lines.push(`${pad}subgraph ${idOf(c.id, 'container')}["${esc(c.label)}"]`);
    for (const child of p.containers)
      if (child.parentId === c.id && !seen.has(child.id)) emitContainer(child, depth + 1);
    for (const n of p.nodes)
      if (!n.external && n.containerId === c.id) lines.push(nodeLine(n, `${pad}  `));
    lines.push(`${pad}end`);
  };
  for (const c of p.containers)
    if (!c.parentId || !containerIds.has(c.parentId)) emitContainer(c, 0);
  // Containers that sit in a parent cycle never get reached from a root; show them at the top.
  for (const c of p.containers) if (!seen.has(c.id)) emitContainer(c, 0);

  for (const n of p.nodes)
    if (n.external || !n.containerId || !containerIds.has(n.containerId))
      lines.push(nodeLine(n, '  '));

  const nodeIds = new Set(p.nodes.map((n) => n.id));
  for (const e of p.edges) {
    if (!nodeIds.has(e.source) || !nodeIds.has(e.target)) continue;
    const text = e.label || e.protocol;
    lines.push(
      `  ${idOf(e.source, 'node')} -->${text ? `|${esc(text)}|` : ''} ${idOf(e.target, 'node')}`,
    );
  }
  return `${lines.join('\n')}\n`;
}
