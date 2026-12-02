import {
  ANIMATION_THEMES,
  BACKGROUND_ROOT_COMPONENT,
  END_SCREEN_COMPONENT,
  type ComponentName,
} from '@edumotion/shared';
import { config } from '../../config.js';
import {
  candidateComponents,
  checkComponentChild,
  checkComponentProps,
  rootComponentFor,
} from '../contracts/component-contracts.js';
import { zodToGbnfSchema } from '../contracts/schema-to-gbnf.js';
import { mapWithConcurrency } from '../pipeline/concurrency.js';
import { runStage } from '../pipeline/retry.js';
import {
  buildComponentGenerationPrompt,
  type ComponentScene,
} from './component-generation.prompt.js';
import {
  SceneComponentsSchema,
  type GeneratedChild,
  type RootComponent,
  type SceneComponents,
} from './component-generation.schema.js';
import { logStageNote } from './stage.logger.js';
import { StageError } from './stage.types.js';
import type { SceneVisualDirection } from './visual-direction.schema.js';

/**
 * Stage 4: component generation.
 *
 * Runs once per scene, after visual direction. The model chooses from the
 * contract registry and fills in props; this module decides what is valid:
 * unknown components and backend-owned ones (Subtitle, and the two components
 * that need React children) are rejected by name, numbers are clamped to the
 * renderer's ranges, and a component with a missing required prop is dropped
 * without regenerating the scene. The root shell — BackgroundScene, or
 * EndScreen on the final scene — is owned here, not by the model.
 */

export interface ComponentGenerationInput {
  jobId: string;
  sceneId: string;
  scene: ComponentScene;
  direction: SceneVisualDirection;
  /** Video theme; the root's theme always comes from the job, not the model. */
  theme: string;
  aspectRatio: string;
  language: string;
  /** True for the last scene, which is rooted in EndScreen instead of BackgroundScene. */
  isLastScene: boolean;
  isCancelled?: () => boolean;
}

export interface GeneratedComponents {
  component: ComponentName;
  props: Record<string, unknown>;
  children: Array<{ component: ComponentName; props: Record<string, unknown> }>;
  issues: string[];
}

export interface ComponentGenerationResult extends GeneratedComponents {
  sceneId: string;
  attempts: number;
  repaired: boolean;
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

/**
 * Apply the contracts to one reply.
 *
 * Deterministic and idempotent: it is used both as the repair hook (after a
 * schema failure) and on the final value, so a scene that parsed but carried an
 * invalid prop is fixed instead of retried.
 */
export function coerceSceneComponents(
  value: SceneComponents,
  expectedRoot: ComponentName,
  theme: string,
): GeneratedComponents {
  const issues: string[] = [];

  const root = expectedRoot as RootComponent;
  if (value.component !== expectedRoot) {
    issues.push(`root ${value.component} replaced by ${expectedRoot}`);
  }

  const rootCheck = checkComponentProps(expectedRoot, value.props);
  issues.push(...rootCheck.issues);
  const props: Record<string, unknown> = { ...(rootCheck.props ?? {}) };
  if (expectedRoot === BACKGROUND_ROOT_COMPONENT) {
    // The theme is a property of the job; a model-chosen one would make two
    // scenes of the same video look unrelated.
    props['theme'] = ANIMATION_THEMES.includes(theme as never) ? theme : 'educational';
  }

  const children: GeneratedComponents['children'] = [];
  for (const child of value.children) {
    const checked = checkComponentChild(child);
    issues.push(...checked.issues);
    if (checked.component) {
      children.push({ component: checked.component, props: checked.props });
    }
  }

  return { component: root, props, children, issues };
}

export async function runComponentGenerationStage(
  input: ComponentGenerationInput,
): Promise<ComponentGenerationResult> {
  const expectedRoot = rootComponentFor(input.isLastScene);
  // One generation plus the configured targeted repairs.
  const attempts = Math.max(1, config.storyboard.componentRepairAttempts + 1);
  // Issues found while repairing a reply are part of the result: a dropped
  // child is exactly what a caller needs to see, even though the scene passed.
  const repairIssues: string[] = [];

  const run = await runStage<SceneComponents>({
    stage: 'component-generation',
    jobId: input.jobId,
    sceneId: input.sceneId,
    attempts,
    temperature: config.storyboard.temperatures.components,
    maxTokens: config.storyboard.maxTokens.components,
    timeoutMs: config.storyboard.stageTimeoutMs,
    jsonSchema: zodToGbnfSchema(SceneComponentsSchema),
    schema: SceneComponentsSchema,
    buildPrompt: (_attempt, repair) =>
      buildComponentGenerationPrompt({
        scene: input.scene,
        direction: input.direction,
        theme: input.theme,
        aspectRatio: input.aspectRatio,
        language: input.language,
        isLastScene: input.isLastScene,
        repair,
      }),
    ...(input.isCancelled ? { isCancelled: input.isCancelled } : {}),
    repair: (parsed) => {
      const coerced = coerceSceneComponents(
        parsed as SceneComponents,
        expectedRoot,
        input.theme,
      );
      repairIssues.push(...coerced.issues);
      if (coerced.children.length === 0) return null;
      const repaired: SceneComponents = {
        component: expectedRoot as RootComponent,
        props: coerced.props,
        children: coerced.children.map((child) => ({
          component: child.component,
          props: child.props,
        })) as GeneratedChild[],
      };
      return {
        value: repaired,
        note: `repaired ${unique(coerced.issues).length} contract issue(s)`,
      };
    },
  });

  const coerced = coerceSceneComponents(run.value, expectedRoot, input.theme);
  if (coerced.children.length === 0) {
    throw new StageError({
      stage: 'component-generation',
      kind: 'schema',
      message: `Scene ${input.sceneId} has no component that satisfies the contract`,
      sceneId: input.sceneId,
      issues: unique(coerced.issues),
      attempts: run.attempts.length,
    });
  }

  const issues = unique([...repairIssues, ...coerced.issues]);
  for (const issue of issues) logStageNote(`${input.sceneId}: ${issue}`);

  return {
    sceneId: input.sceneId,
    component: coerced.component,
    props: coerced.props,
    children: coerced.children,
    issues,
    attempts: run.attempts.length,
    repaired: run.repaired || issues.length > 0,
  };
}

/**
 * Stage 4 for every scene, in parallel up to the configured limit.
 *
 * The input order is preserved: assembly keys scenes by id, and the storyboard
 * must not depend on which model call finished first.
 */
export async function runComponentGenerationStages(
  inputs: ComponentGenerationInput[],
  limit = config.storyboard.maxParallelScenes,
): Promise<ComponentGenerationResult[]> {
  if (inputs.length === 0) return [];

  return mapWithConcurrency(inputs, limit, async (input) => {
    if (input.isCancelled?.()) {
      throw new StageError({
        stage: 'component-generation',
        kind: 'cancelled',
        message: 'Component generation cancelled before the scene started',
        sceneId: input.sceneId,
        attempts: 0,
      });
    }
    return runComponentGenerationStage(input);
  });
}

/** Candidate components offered for a pattern; exported for tests and the prompt. */
export { candidateComponents };
