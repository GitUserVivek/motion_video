import {
  BACKGROUND_ROOT_COMPONENT,
  END_SCREEN_COMPONENT,
  SCENE_CHILD_COMPONENTS,
  type ComponentName,
} from '@edumotion/shared';
import { z } from 'zod';

/**
 * Stage 4 output: the composition of one scene.
 *
 * There are no frame numbers and no scene ids here — boundaries were decided in
 * stage 2 and are computed in `pipeline/frames.ts`. The root is one of the two
 * shell components (the backend owns the choice), and children are the visuals
 * the viewer actually sees. `props` stays a free-form record at the schema
 * level because each component has its own contract; `component-contracts.ts`
 * validates it immediately after parsing, before anything reaches the
 * storyboard.
 */

export const ROOT_COMPONENTS = [BACKGROUND_ROOT_COMPONENT, END_SCREEN_COMPONENT] as const;

export type RootComponent = (typeof ROOT_COMPONENTS)[number];

/**
 * Component names a child may use. Root components and Subtitle are excluded by
 * the shared list, so an invented root or a model-authored caption cannot even
 * parse.
 */
export const CHILD_COMPONENT_NAMES = SCENE_CHILD_COMPONENTS as [
  ComponentName,
  ...ComponentName[],
];

export const GeneratedChildSchema = z.object({
  component: z.enum(CHILD_COMPONENT_NAMES),
  props: z.record(z.unknown()),
});

export type GeneratedChild = z.infer<typeof GeneratedChildSchema>;

/** Three visuals is the most a 9:16 frame can carry and stay readable. */
export const MAX_SCENE_CHILDREN = 3;

export const SceneComponentsSchema = z.object({
  component: z.enum(ROOT_COMPONENTS),
  props: z.record(z.unknown()),
  children: z.array(GeneratedChildSchema).min(1).max(MAX_SCENE_CHILDREN),
});

export type SceneComponents = z.infer<typeof SceneComponentsSchema>;
