import { SCENE_PURPOSES, type ScenePurpose } from '@edumotion/shared';
import { z } from 'zod';

// Defined in @edumotion/shared so the renderer and the planner cannot drift.
export { SCENE_PURPOSES };
export type { ScenePurpose };

export const ScenePurposeSchema = z.enum(SCENE_PURPOSES);

/**
 * Stage 2 output: meaningful scenes over the narration.
 *
 * There are deliberately no `startFrame`/`endFrame` fields. Boundaries are a
 * property of the narration (which segments belong together), and the timeline
 * is computed from them in `pipeline/frames.ts`.
 */
export const ScenePlanSchema = z.object({
  scenes: z.array(
    z.object({
      id: z.string(),
      purpose: ScenePurposeSchema,
      title: z.string(),
      /** Indexes into the narration segments from stage 1; each exactly once. */
      segmentIndexes: z.array(z.number()).min(1),
      keyConcepts: z.array(z.string()).max(4),
      objective: z.string(),
    }),
  ).min(1).max(12),
});

export type ScenePlan = z.infer<typeof ScenePlanSchema>;
export type ScenePlanEntry = ScenePlan['scenes'][number];
