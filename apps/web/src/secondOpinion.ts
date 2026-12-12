import {
  adviceState,
  basisHash,
  currentAdvice,
  migrateProject,
  sameTopic,
  setAdviceStatus,
  type Advice,
  type Project,
  type Requirement,
  type ReviewQuestion,
  type ReviewResponse,
  type ReviewTopic,
} from '@cloudarchitect/domain';

export const RESOLVED_NOTE = 'Resolved by a later second opinion';
export const REPLACED_NOTE = 'Replaced by newer advice';

/**
 * A generated project as it replaces the current one: it keeps the current project id, takes the
 * next revision, and starts with no second opinions (earlier advice stays with the kept version).
 */
export function replaceWithGenerated(generated: unknown, current: Project | undefined): Project {
  const p = migrateProject(generated);
  return {
    ...p,
    projectId: current?.projectId ?? p.projectId,
    revision: (current?.revision ?? 0) + 1,
    secondOpinions: [],
  };
}

/**
 * Append the new opinion and close the earlier open advice it says is now resolved. Advice on the same
 * topic as earlier advice (`sameTopic`) is not added twice:
 * - dismissed earlier, or done with its components unchanged: left out and counted in `repeatsLeftOut`;
 * - open, from another model: left out, and the earlier advice lists the model in `alsoRaisedBy`;
 * - open, from the same model: left out and counted;
 * - outdated (its components changed): the new advice is kept and the earlier one is closed.
 */
export function applyOpinion(
  p: Project,
  r: Extract<ReviewResponse, { status: 'advice' }>,
  now: Date,
): Project {
  const open = new Set(
    p.secondOpinions.flatMap((o) => o.advice.filter((a) => a.status === 'open').map((a) => a.id)),
  );
  let next: Project = p;
  for (const id of r.resolvedAdviceIds) {
    if (open.has(id)) next = setAdviceStatus(next, id, 'done', RESOLVED_NOTE, now);
  }
  const earlier = currentAdvice(next).map((x) => x.advice);
  const kept: Advice[] = [];
  const confirmed = new Set<string>();
  const replaced = new Set<string>();
  let repeats = 0;
  for (const a of r.opinion.advice) {
    const match = earlier.find((e) => sameTopic(e, a));
    if (!match) {
      kept.push(a);
      continue;
    }
    const state = adviceState(next, match);
    if (state === 'outdated') {
      kept.push(a);
      replaced.add(match.id);
    } else if (state === 'done' && basisHash(next, match) !== match.basisHash) {
      kept.push(a);
    } else if (state === 'open' && !earlierModels(next, match).has(r.opinion.model)) {
      confirmed.add(match.id);
    } else {
      repeats++;
    }
  }
  const raised = { opinionId: r.opinion.id, model: r.opinion.model, at: r.opinion.createdAt };
  next = {
    ...next,
    secondOpinions: [
      ...next.secondOpinions.map((o) => ({
        ...o,
        advice: o.advice.map((a) =>
          confirmed.has(a.id) ? { ...a, alsoRaisedBy: [...(a.alsoRaisedBy ?? []), raised] } : a,
        ),
      })),
      { ...r.opinion, advice: kept, ...(repeats > 0 ? { repeatsLeftOut: repeats } : {}) },
    ],
  };
  for (const id of replaced) next = setAdviceStatus(next, id, 'done', REPLACED_NOTE, now);
  return next;
}

/** The models that already gave this advice: its own record's model and any that confirmed it. */
function earlierModels(p: Project, a: Advice): Set<string> {
  const owner = p.secondOpinions.find((o) => o.advice.some((x) => x.id === a.id));
  return new Set([...(owner ? [owner.model] : []), ...(a.alsoRaisedBy ?? []).map((x) => x.model)]);
}

/** Answered questions become confirmed `C-<topic>` requirements; a repeat answer replaces the earlier one. */
export function applyAnswers(
  p: Project,
  answers: Partial<Record<ReviewTopic, string>>,
  questions: ReviewQuestion[],
): Project {
  const added = questions.flatMap((q): Requirement[] => {
    const answer = answers[q.topic]?.trim();
    if (!answer) return [];
    return [
      {
        id: `C-${q.topic}`,
        text: `${q.text} ${answer}`.slice(0, 2000),
        type: 'functional',
        status: 'confirmed',
        provenance: 'clarification',
      },
    ];
  });
  if (added.length === 0) return p;
  const ids = new Set(added.map((r) => r.id));
  return { ...p, requirements: [...p.requirements.filter((r) => !ids.has(r.id)), ...added] };
}
