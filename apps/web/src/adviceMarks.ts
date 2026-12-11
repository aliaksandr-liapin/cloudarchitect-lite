import { adviceState, currentAdvice, type Advice, type Project } from '@cloudarchitect/domain';

/** What a component's second-opinion marker shows: how many open items, and whether any is outdated. */
export type AdviceMark = { count: number; outdated: boolean };

/**
 * Open advice per component (node or container id), outdated items included. Advice on a connector
 * goes on the component it points at, as for checks. Done and dismissed advice has no marker.
 */
export function adviceMarks(project: Project): Map<string, AdviceMark> {
  const marks = new Map<string, AdviceMark>();
  for (const { advice } of currentAdvice(project)) {
    const state = adviceState(project, advice);
    if (state !== 'open' && state !== 'outdated') continue;
    for (const id of adviceTargets(project, advice)) {
      const mark = marks.get(id) ?? { count: 0, outdated: false };
      marks.set(id, { count: mark.count + 1, outdated: mark.outdated || state === 'outdated' });
    }
  }
  return marks;
}

/** The components an advice item is about, as its marker shows it: connectors count as their target. */
export function adviceTargets(project: Project, advice: Advice): string[] {
  return [
    ...new Set([
      ...advice.nodeIds,
      ...advice.containerIds,
      ...project.edges.filter((e) => advice.edgeIds.includes(e.id)).map((e) => e.target),
    ]),
  ];
}
