import { PALETTE_IDS } from '@edumotion/shared';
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
 * The visual patterns a scene may recommend, and the component stage 4 builds
 * for each one. The list is deliberately the same size as the component set
 * that teaches a single idea, so a scene cannot ask for a pattern the renderer
 * has no composition for.
 */
export const VISUAL_PATTERN_IDS = [
  'process-flow', // ordered steps → ProcessFlow
  'comparison', // two sides against each other → SplitScreenComparison
  'timeline', // dated / historical sequence → Timeline
  'callout', // one part pointed out and labelled → AnnotatedCallout
  'diagram', // how parts make a whole / a cycle → ConceptDiagram
  'number', // one quantity is the point → AnimatedNumber
  'question', // a question put to the viewer → QuestionCard
  'summary', // a recap card → SummaryScene
] as const;

export type VisualPattern = (typeof VISUAL_PATTERN_IDS)[number];

/** Background textures the renderer can paint (see BackgroundScene). */
export const BACKGROUND_PATTERNS = ['none', 'dots', 'grid', 'waves'] as const;

/** How busy the frame may get; a hook should not be as dense as a diagram. */
export const VISUAL_COMPLEXITIES = ['low', 'medium', 'high'] as const;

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
