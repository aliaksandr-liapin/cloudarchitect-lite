import { z } from 'zod';
import { ModelChoice } from './models.js';
import { LIMITS, Project, Requirement } from './project.js';
import { DesignToggles } from './toggles.js';
import { ReviewQuestion, ReviewTopic, SecondOpinion } from './advice.js';

export { GapTopic, Question } from './gaps.js';
import { GapTopic, Question } from './gaps.js';

/** Answer value meaning "let the model decide". */
export const YOU_DECIDE = 'you-decide';

export const GenerateRequest = z.object({
  prompt: z.string().min(1).max(LIMITS.maxPromptChars),
  catalogVersion: z.string(),
  model: ModelChoice.optional(),
  toggles: DesignToggles.default({}),
  reviewRequirements: z.boolean().default(false),
});
export type GenerateRequest = z.infer<typeof GenerateRequest>;

export const ContinueRequest = z
  .object({
    operationId: z.string().uuid(),
    operationToken: z.string().max(64_000),
    answers: z.partialRecord(GapTopic, z.string().min(1).max(500)).default({}),
    requirements: z.array(Requirement).min(1).max(100).optional(),
  })
  .refine((r) => new Set(r.requirements?.map((q) => q.id)).size === (r.requirements?.length ?? 0), {
    message: 'Requirement ids must be unique',
    path: ['requirements'],
  });
export type ContinueRequest = z.infer<typeof ContinueRequest>;

export type GenerateResponse =
  | {
      status: 'questions';
      operationId: string;
      operationToken: string;
      requirements: Requirement[];
      assumptions: string[];
      questions: Question[];
    }
  | { status: 'done'; project: Project; usage: { costUsd: number } };

export const ReviewMode = z.enum(['ask-allowed', 'advice-only']);
export type ReviewMode = z.infer<typeof ReviewMode>;

export const ReviewRequest = z.object({
  project: Project,
  model: ModelChoice.optional(),
  mode: ReviewMode,
  skipped: z.array(ReviewTopic).default([]),
  /** Questions from the first call, echoed so the server can store them on the opinion. */
  questionsAsked: z.array(ReviewQuestion).default([]),
});
export type ReviewRequest = z.infer<typeof ReviewRequest>;

export type ReviewResponse =
  | { status: 'questions'; questions: ReviewQuestion[]; usage: { costUsd: number } }
  | {
      status: 'advice';
      opinion: SecondOpinion;
      resolvedAdviceIds: string[];
      usage: { costUsd: number };
    };
