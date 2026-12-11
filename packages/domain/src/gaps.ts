import { z } from 'zod';

/** Fixed list of gaps the clarification step may ask about. */
export const GapTopic = z.enum([
  'auth-methods',
  'user-scale',
  'data-retention',
  'region-residency',
  'compliance',
  'notifications',
  'media-processing',
  'integrations',
  'availability-target',
]);
export type GapTopic = z.infer<typeof GapTopic>;

export const Question = z.object({
  topic: GapTopic,
  text: z.string().min(1).max(500),
  suggestions: z.array(z.string().min(1).max(120)).min(2).max(4),
});
export type Question = z.infer<typeof Question>;
