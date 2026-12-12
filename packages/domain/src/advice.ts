import { z } from 'zod';
import { GapTopic } from './gaps.js';
import { ModelChoice } from './models.js';
import { byId, canonical, fnv1a } from './hash.js';
import type { Project } from './project.js';

/** Everything the clarification step can ask about, plus topics only a review asks about. */
export const ReviewTopic = z.enum([
  ...GapTopic.options,
  'cost-sensitivity',
  'traffic-pattern',
  'team-operations',
]);
export type ReviewTopic = z.infer<typeof ReviewTopic>;

export const ReviewQuestion = z.object({
  topic: ReviewTopic,
  text: z.string().min(1).max(500),
  suggestions: z.array(z.string().min(1).max(120)).min(2).max(4),
});
export type ReviewQuestion = z.infer<typeof ReviewQuestion>;

export const AdviceArea = z.enum(['cost', 'reliability', 'security', 'operations', 'fit']);
export type AdviceArea = z.infer<typeof AdviceArea>;

export const AdviceStatus = z.enum(['open', 'done', 'dismissed']);
export type AdviceStatus = z.infer<typeof AdviceStatus>;

const Id = z.string().min(1).max(128);

/** A later second opinion, from another model, that gave the same advice again. */
export const AlsoRaised = z.object({ opinionId: Id, model: ModelChoice, at: z.iso.datetime() });
export type AlsoRaised = z.infer<typeof AlsoRaised>;

export const Advice = z.object({
  id: Id,
  area: AdviceArea,
  title: z.string().min(1).max(120),
  noticed: z.string().min(1).max(500),
  whyHere: z.string().min(1).max(500),
  action: z.string().min(1).max(500),
  requirementIds: z.array(Id).default([]),
  nodeIds: z.array(Id).default([]),
  edgeIds: z.array(Id).default([]),
  containerIds: z.array(Id).default([]),
  factIds: z.array(Id).default([]),
  docUrls: z.array(z.url()).default([]),
  status: AdviceStatus.default('open'),
  statusNote: z.string().max(500).optional(),
  statusChangedAt: z.iso.datetime().optional(),
  basisHash: z.string(),
  alsoRaisedBy: z.array(AlsoRaised).optional(),
});
export type Advice = z.infer<typeof Advice>;

export const MAX_ADVICE_PER_OPINION = 10;
export const MAX_REVIEW_QUESTIONS = 3;

export const SecondOpinion = z.object({
  id: Id,
  createdAt: z.iso.datetime(),
  model: ModelChoice,
  contentHash: z.string(),
  questionsAsked: z.array(ReviewQuestion).max(MAX_REVIEW_QUESTIONS).default([]),
  advice: z.array(Advice).max(MAX_ADVICE_PER_OPINION),
  /** Advice this opinion repeated from earlier records and that was left out. */
  repeatsLeftOut: z.number().int().min(0).optional(),
});
export type SecondOpinion = z.infer<typeof SecondOpinion>;

type Cited = Pick<Advice, 'requirementIds' | 'nodeIds' | 'edgeIds' | 'containerIds'>;

/** FNV-1a hash of the cited elements only (layout excluded), so advice goes stale when what it cites changes. */
export function basisHash(project: Project, a: Cited): string {
  const pick = <T extends { id: string }>(items: readonly T[], ids: readonly string[]) =>
    byId(items.filter((i) => ids.includes(i.id)));
  return fnv1a(
    JSON.stringify(
      canonical({
        requirements: pick(project.requirements, a.requirementIds),
        containers: pick(project.containers, a.containerIds),
        nodes: pick(project.nodes, a.nodeIds),
        edges: pick(project.edges, a.edgeIds),
      }),
    ),
  );
}

export function adviceState(project: Project, a: Advice): AdviceStatus | 'outdated' {
  if (a.status === 'open' && basisHash(project, a) !== a.basisHash) return 'outdated';
  return a.status;
}

/**
 * Whether two pieces of advice are about the same thing: the same area, and at least one shared
 * component, connector, container or verified AWS fact. Advice that cites none of those never matches.
 */
export function sameTopic(a: Advice, b: Advice): boolean {
  if (a.area !== b.area) return false;
  const shared = (x: readonly string[], y: readonly string[]) => x.some((id) => y.includes(id));
  return (
    shared(a.nodeIds, b.nodeIds) ||
    shared(a.edgeIds, b.edgeIds) ||
    shared(a.containerIds, b.containerIds) ||
    shared(a.factIds, b.factIds)
  );
}

/** All advice items across records, newest record first. */
export function currentAdvice(project: Project): { opinion: SecondOpinion; advice: Advice }[] {
  return [...project.secondOpinions]
    .sort((x, y) => (x.createdAt < y.createdAt ? 1 : x.createdAt > y.createdAt ? -1 : 0))
    .flatMap((opinion) => opinion.advice.map((advice) => ({ opinion, advice })));
}

export function adviceSummary(project: Project): { total: number; done: number } {
  const all = currentAdvice(project);
  return { total: all.length, done: all.filter((x) => x.advice.status === 'done').length };
}

export function setAdviceStatus(
  project: Project,
  adviceId: string,
  status: AdviceStatus,
  note: string | undefined,
  now: Date,
): Project {
  return {
    ...project,
    secondOpinions: project.secondOpinions.map((o) => ({
      ...o,
      advice: o.advice.map((a) =>
        a.id === adviceId
          ? { ...a, status, statusNote: note, statusChangedAt: now.toISOString() }
          : a,
      ),
    })),
  };
}
