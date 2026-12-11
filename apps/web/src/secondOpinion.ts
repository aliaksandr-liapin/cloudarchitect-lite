import {
  setAdviceStatus,
  type Project,
  type Requirement,
  type ReviewQuestion,
  type ReviewResponse,
  type ReviewTopic,
} from '@cloudarchitect/domain';

export const RESOLVED_NOTE = 'Resolved by a later second opinion';

/** Append the new opinion and close the earlier open advice it says is now resolved. */
export function applyOpinion(
  p: Project,
  r: Extract<ReviewResponse, { status: 'advice' }>,
  now: Date,
): Project {
  const open = new Set(
    p.secondOpinions.flatMap((o) => o.advice.filter((a) => a.status === 'open').map((a) => a.id)),
  );
  let next: Project = { ...p, secondOpinions: [...p.secondOpinions, r.opinion] };
  for (const id of r.resolvedAdviceIds) {
    if (open.has(id)) next = setAdviceStatus(next, id, 'done', RESOLVED_NOTE, now);
  }
  return next;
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
