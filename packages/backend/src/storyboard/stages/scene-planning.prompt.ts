import type { ContentOutline } from './content-understanding.schema.js';
import type { StagePrompt } from './stage.types.js';

export const SCENE_PLANNING_SYSTEM_PROMPT =
  'You are an educational video storyboard planner. You group a narration into ' +
  'scenes that each teach one thing. You never rewrite the narration and never ' +
  'invent content. You reply with one JSON object only.';

function segmentList(outline: ContentOutline): string {
  return outline.segments
    .map((segment) => `${segment.index}. [${segment.role}] ${segment.text}`)
    .join('\n');
}

function outlineSummary(outline: ContentOutline): string {
  const lines = [
    `Topic: ${outline.topic}`,
    `Domain: ${outline.domain}`,
    `Objective: ${outline.learningObjectives.join('; ')}`,
    outline.concepts.length > 0
      ? `Concepts: ${outline.concepts.map((concept) => concept.name).join(', ')}`
      : '',
    outline.processes.length > 0
      ? `Processes: ${outline.processes.map((process) => `${process.name} (${process.steps.length} steps)`).join(', ')}`
      : '',
    outline.comparisons.length > 0
      ? `Comparisons: ${outline.comparisons.map((comparison) => `${comparison.left} vs ${comparison.right}`).join(', ')}`
      : '',
  ];
  return lines.filter(Boolean).join('\n');
}

/**
 * Stage 2 prompt: boundaries only.
 *
 * The scene count is not prescribed. A three-scene video (hook, explanation,
 * recap) and a seven-step process are both valid answers; the narration decides.
 */
export function buildScenePlanningPrompt(input: {
  outline: ContentOutline;
  audioSeconds: number;
  fps: number;
  language: string;
  repair?: string | null;
}): StagePrompt {
  const repair = input.repair ? `\nCORRECTION FROM THE PREVIOUS ATTEMPT:\n${input.repair}\n` : '';

  return {
    system: SCENE_PLANNING_SYSTEM_PROMPT,
    user: `Group the narration segments below into scenes.

${outlineSummary(input.outline)}

NARRATION SEGMENTS (numbered, in order):
${segmentList(input.outline)}

VIDEO: ${input.audioSeconds.toFixed(1)}s at ${input.fps} fps | language: ${input.language}
${repair}
WHEN A NEW SCENE STARTS (and only then):
- a new concept, term or entity is introduced;
- a new step of a process begins;
- a comparison switches from one side to the other;
- a clear time shift happens (then, next, after that, finally);
- a meaningful example begins;
- the conclusion or recap is delivered.

DO NOT:
- split just to make scenes equal in length;
- force a minimum number of scenes — a 12-second narration may need two;
- paraphrase, shorten or rewrite a segment;
- drop a segment.

RULES:
- Every segment index appears in exactly one scene, in ascending order across the plan.
- 1 to 12 scenes.
- "purpose" is one of: hook, define, process, compare, example, data, explain, recap, ending.
- "title" is a short heading in the target language, 2-6 words, naming the idea (not a narration fragment).
- "keyConcepts" are 1-4 concrete nouns from the scene's own segments.
- The last scene's purpose is recap or ending.

REPLY WITH THIS JSON SHAPE:
{
  "scenes": [
    {
      "id": "scene-1",
      "purpose": "hook",
      "title": "short heading",
      "segmentIndexes": [0],
      "keyConcepts": ["profit"],
      "objective": "what this scene makes the viewer understand"
    }
  ]
}`,
  };
}
