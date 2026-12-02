import type { ContentOutline } from './content-understanding.schema.js';
import type { ScenePurpose } from './scene-planning.schema.js';
import type { StagePrompt } from './stage.types.js';

export const VISUAL_DIRECTION_SYSTEM_PROMPT =
  'You are an educational video art director. You describe the picture for ' +
  'one scene using only the objects its narration names. You never invent ' +
  'people, labels, numbers or examples. You write search phrases in English. ' +
  'You reply with one JSON object only.';

export interface VisualDirectionScene {
  purpose: ScenePurpose;
  title: string;
  narration: string;
  objective: string;
  keyConcepts: string[];
}

/** The ideas stage 1 found; they tell the director what is worth showing. */
function conceptHint(outline: ContentOutline): string {
  const concepts = outline.concepts.slice(0, 6).map((concept) => concept.name);
  return concepts.length > 0 ? concepts.join(', ') : 'none';
}

/**
 * Stage 3 prompt: the picture for one scene.
 *
 * One responsibility only — no components, no props, no frame numbers. Those
 * are stage 4's job, and asking for them here is what made the legacy prompt
 * large and unreliable.
 */
export function buildVisualDirectionPrompt(input: {
  scene: VisualDirectionScene;
  outline: ContentOutline;
  theme: string;
  language: string;
  repair?: string | null;
}): StagePrompt {
  const { scene, outline } = input;
  const repair = input.repair
    ? `\nCORRECTION FROM THE PREVIOUS ATTEMPT:\n${input.repair}\n`
    : '';

  return {
    system: VISUAL_DIRECTION_SYSTEM_PROMPT,
    user: `Describe the picture for the scene below.

VIDEO: ${outline.topic} | domain: ${outline.domain} | for: ${outline.audience}
THEME: ${input.theme} | NARRATION LANGUAGE: ${input.language}

SCENE ${scene.purpose}: "${scene.title}"
NARRATION (the only source of objects):
${scene.narration}
WHAT IT TEACHES: ${scene.objective}
IDEAS IN THE VIDEO: ${conceptHint(outline)}
SCENE CONCEPTS: ${scene.keyConcepts.join(', ') || 'none'}
${repair}
RULES:
- Show only things this narration names or the video's own subject. Never invent an object, a person, a label or a number.
- "visualBrief" is one sentence: what a viewer sees. "primaryVisual" is the one thing the frame is about; "supportingVisual" is at most one second element, or "".
- "keyTerms" are 2–3 concrete nouns copied from this scene's narration.
- "assetQueries" are 1–3 English searches for those objects. Each is 2–4 meaningful words, names a visible thing, and adds the domain where it helps ("cube geometry", "shop profit"). Prefer words a stock photo or a diagram could actually match. Never search for a sentence, a verb phrase or an abstract idea.
- "visualRelationships" are 0–3 short phrases saying how the elements relate ("profit above loss", "edge meets vertex").
- "suggestedPalette" must be one of: sky, violet, coral, teal, sunshine, rose, mint, indigo. Omit it when the theme already decides.
- "backgroundPattern" is one of: none, dots, grid, waves. "visualComplexity" is low, medium or high.

CHOOSE "recommendedVisualPattern" BY WHAT THE NARRATION DOES:
- process-flow: it walks through ordered steps.
- comparison: it puts two things against each other.
- timeline: it follows dates, periods or history.
- callout: it points at one part or label of a thing.
- diagram: it shows how parts make a whole, or a cycle.
- number: one quantity is the point of the scene.
- question: it asks the viewer something.
- summary: it recaps what was already shown.
Pick exactly one. When two fit, pick the one the narration spends more words on.

REPLY WITH THIS JSON SHAPE:
{
  "visualBrief": "one sentence",
  "primaryVisual": "one thing",
  "supportingVisual": "second thing or empty",
  "keyTerms": ["noun", "noun"],
  "assetQueries": ["two word search", "domain context search"],
  "visualRelationships": ["short phrase"],
  "recommendedVisualPattern": "process-flow|comparison|timeline|callout|diagram|number|question|summary",
  "suggestedPalette": "sky|violet|coral|teal|sunshine|rose|mint|indigo",
  "backgroundPattern": "none|dots|grid|waves",
  "visualComplexity": "low|medium|high"
}`,
  };
}
