import {
  BACKGROUND_PATTERNS,
  PALETTE_IDS,
  VISUAL_COMPLEXITIES,
  VISUAL_PATTERNS,
} from '@edumotion/shared';
import { z } from 'zod';

/**
 * Stage 3 output: how one scene should look.
 *
 * This is direction, not composition: it names what the viewer sees and which
 * visual pattern fits the narration. Stage 4 chooses the actual component and
 * props, and the frame arithmetic stays in `pipeline/frames.ts`. Every array is
 * bounded because a per-scene reply has a small token budget, and every enum
 * is one the renderer really supports.
 */

/**
 * The visual patterns a scene may recommend. They live in @edumotion/shared
 * (with scene purposes and background patterns) so stage 3 and the component
 * contracts stage 4 builds from them cannot drift apart.
 */
export const VISUAL_PATTERN_IDS = VISUAL_PATTERNS;

export { BACKGROUND_PATTERNS, VISUAL_COMPLEXITIES };
export type { VisualPattern } from '@edumotion/shared';

export const VisualDirectionSchema = z.object({
  /** One sentence describing the frame to a person who cannot see it. */
  visualBrief: z.string().min(1),
  /** The single thing the frame is about. */
  primaryVisual: z.string().min(1),
  /** A second element, or '' when the frame should stay focused. */
  supportingVisual: z.string(),
  /** Concrete nouns taken from this scene's narration. */
  keyTerms: z.array(z.string()).min(2).max(3),
  /** English provider searches, 2–4 words, one visible subject each. */
  assetQueries: z.array(z.string()).min(1).max(3),
  /** How the primary and supporting visuals relate. */
  visualRelationships: z.array(z.string()).max(3),
  recommendedVisualPattern: z.enum(VISUAL_PATTERN_IDS),
  /**
   * Optional: assembly rotates palettes deterministically per scene, so a
   * missing or repeated suggestion must not be a reason to retry the model.
   */
  suggestedPalette: z.enum(PALETTE_IDS).optional(),
  backgroundPattern: z.enum(BACKGROUND_PATTERNS),
  visualComplexity: z.enum(VISUAL_COMPLEXITIES),
});

export type SceneVisualDirection = z.infer<typeof VisualDirectionSchema>;
