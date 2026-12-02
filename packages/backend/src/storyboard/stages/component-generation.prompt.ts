import {
  BACKGROUND_ROOT_COMPONENT,
  END_SCREEN_COMPONENT,
} from '@edumotion/shared';
import { candidateComponents, describeContracts } from '../contracts/component-contracts.js';
import type { SceneVisualDirection } from './visual-direction.schema.js';
import type { ScenePurpose } from './scene-planning.schema.js';
import type { StagePrompt } from './stage.types.js';

export const COMPONENT_GENERATION_SYSTEM_PROMPT =
  'You are an educational video animator. You compose one scene from the ' +
  'components and prop contracts you are given. You never invent a component, ' +
  'a prop or a visual effect that is not in the contract. You reply with one ' +
  'JSON object only.';

/** The part of a planned scene stage 4 needs. */
export interface ComponentScene {
  purpose: ScenePurpose;
  title: string;
  narration: string;
  objective: string;
}

/**
 * Stage 4 prompt: the composition of one scene.
 *
 * The component menu is the contract registry itself, so the model reads the
 * same prop names, enums and ranges the validator enforces. That is the whole
 * point of the stage: the legacy prompt asked for props in prose and the
 * renderer coerced whatever came back.
 */
export function buildComponentGenerationPrompt(input: {
  scene: ComponentScene;
  direction: SceneVisualDirection;
  theme: string;
  aspectRatio: string;
  language: string;
  isLastScene: boolean;
  repair?: string | null;
}): StagePrompt {
  const { scene, direction } = input;
  const candidates = candidateComponents(direction.recommendedVisualPattern);
  const root = input.isLastScene ? END_SCREEN_COMPONENT : BACKGROUND_ROOT_COMPONENT;
  const repair = input.repair
    ? `\nCORRECTION FROM THE PREVIOUS ATTEMPT:\n${input.repair}\n`
    : '';

  return {
    system: COMPONENT_GENERATION_SYSTEM_PROMPT,
    user: `Compose the scene below from the components in the contract.

SCENE ${scene.purpose}: "${scene.title}"
NARRATION (the only source of facts and objects):
${scene.narration}
WHAT IT TEACHES: ${scene.objective}
ART DIRECTION: ${direction.visualBrief}
MAIN VISUAL: ${direction.primaryVisual}${direction.supportingVisual ? ` | SECOND: ${direction.supportingVisual}` : ''}
PATTERN: ${direction.recommendedVisualPattern} | COMPLEXITY: ${direction.visualComplexity}
THEME: ${input.theme} | ASPECT: ${input.aspectRatio} | TEXT LANGUAGE: ${input.language}
${repair}
COMPONENT CONTRACT (these are the only components and props you may use):
${describeContracts(candidates)}

RULES:
- The root is ${root}. You do not choose it. Its children are the visuals.
- Use 1–3 children, best first. Never add a second visual that shows the same thing.
- Pick ONE component from the contract that matches the pattern, then add at most one supporting visual.
- Use each component at most once. Every prop name must exist in that component's contract; omit a prop instead of inventing one.
- Only show objects, labels and numbers this narration states. Never invent a person, a label or a statistic.
- On-screen text stays in ${input.language} and stays short. Do not write the narration into a component.
- Never emit Subtitle, BackgroundScene or EndScreen as a child; the backend owns the shell and the captions.

REPLY WITH THIS JSON SHAPE:
{
  "component": "${root}",
  "props": {},
  "children": [
    { "component": "${candidates[0] ?? 'AnimatedText'}", "props": {} }
  ]
}`,
  };
}
