import { z } from 'zod';

/**
 * Stage 1 output: what the narration teaches, in the narration's own terms.
 *
 * Everything here is describing the script the viewer will hear — it is not a
 * plan yet (no scenes) and not a design yet (no components). Numbers and named
 * entities are kept verbatim so later stages can check themselves against the
 * source instead of inventing examples.
 */
export const ContentOutlineSchema = z.object({
  topic: z.string(),
  domain: z.string(),
  audience: z.string(),
  learningObjectives: z.array(z.string()).min(1).max(4),
  concepts: z.array(
    z.object({
      name: z.string(),
      definition: z.string(),
    }),
  ).min(1).max(10),
  entities: z.array(
    z.object({
      name: z.string(),
      kind: z.enum(['object', 'person', 'place', 'organism', 'symbol', 'quantity']),
    }),
  ).max(12),
  processes: z.array(
    z.object({
      name: z.string(),
      steps: z.array(z.string()).min(2).max(8),
    }),
  ).max(4),
  comparisons: z.array(
    z.object({
      left: z.string(),
      right: z.string(),
      criterion: z.string(),
    }),
  ).max(4),
  examples: z.array(z.string()).max(4),
  facts: z.array(
    z.object({
      text: z.string(),
      kind: z.enum(['number', 'percentage', 'date', 'formula', 'statistic', 'other']),
      value: z.string(),
    }),
  ).max(10),
  historicalEvents: z.array(
    z.object({
      when: z.string(),
      label: z.string(),
    }),
  ).max(6),
  conclusion: z.string(),
  /** The narration in order; scene planning may only group these. */
  segments: z.array(
    z.object({
      index: z.number(),
      text: z.string(),
      role: z.enum(['hook', 'explain', 'example', 'compare', 'conclusion']),
    }),
  ).min(1).max(24),
});

export type ContentOutline = z.infer<typeof ContentOutlineSchema>;
