import type { ContentAnalysis } from '@edumotion/shared';
import { languageRules } from '../../prompts/llm_prompts.js';
import type { StagePrompt } from './stage.types.js';

export const CONTENT_UNDERSTANDING_SYSTEM_PROMPT =
  'You are a precise educational content analyst. You read a narration and ' +
  'describe what it teaches. You never add facts, numbers, examples or names ' +
  'that are absent from the narration. You reply with one JSON object only.';

/** Compact view of an existing analysis; the narration stays the source of truth. */
function analysisHint(analysis?: ContentAnalysis): string {
  if (!analysis) return 'No prior analysis.';
  return [
    `topic: ${analysis.topic}`,
    `domain: ${analysis.domain}`,
    `key terms: ${analysis.keyTerms.slice(0, 6).map((term) => term.term).join(', ') || 'none'}`,
    `claims: ${analysis.claims.slice(0, 4).map((claim) => claim.value ?? claim.text).join(' | ') || 'none'}`,
  ].join('\n');
}

/**
 * Stage 1 prompt.
 *
 * One job: understand the narration. No scene boundaries, no visuals, no frame
 * numbers — those belong to later stages, and including them here is what made
 * the old single prompt unmanageable.
 */
export function buildContentUnderstandingPrompt(input: {
  script: string;
  language: string;
  analysis?: ContentAnalysis;
  repair?: string | null;
}): StagePrompt {
  const repair = input.repair ? `\nCORRECTION FROM THE PREVIOUS ATTEMPT:\n${input.repair}\n` : '';

  return {
    system: CONTENT_UNDERSTANDING_SYSTEM_PROMPT,
    user: `Read the narration below and return one JSON object describing it.

NARRATION (the only source of facts):
${input.script}

TARGET LANGUAGE: ${input.language}
${languageRules(input.language)}

EXISTING ANALYSIS (may be wrong or empty — the narration wins):
${analysisHint(input.analysis)}
${repair}
RULES:
- Never invent information. If the narration does not state a number, date or example, it must not appear in your reply.
- Copy numbers, units and terminology exactly as the narration writes them.
- "concepts" are the ideas being taught, each with a one-sentence definition in the target language.
- "entities" are the concrete things named (object, person, place, organism, symbol, quantity).
- "processes" only when the narration describes ordered steps; steps in narration order.
- "comparisons" only when the narration contrasts two things.
- "facts" only when the narration states a number, percentage, date, formula or statistic; "value" is the exact token from the narration.
- "segments" must be the narration split into the smallest complete idea units, in order, using the narration's own words. Together they must cover the whole narration.

REPLY WITH THIS JSON SHAPE:
{
  "topic": "short topic in the target language",
  "domain": "school subject, e.g. mathematics",
  "audience": "who this is for",
  "learningObjectives": ["what the viewer learns"],
  "concepts": [{ "name": "...", "definition": "..." }],
  "entities": [{ "name": "...", "kind": "object|person|place|organism|symbol|quantity" }],
  "processes": [{ "name": "...", "steps": ["..."] }],
  "comparisons": [{ "left": "...", "right": "...", "criterion": "..." }],
  "examples": ["..."],
  "facts": [{ "text": "...", "kind": "number|percentage|date|formula|statistic|other", "value": "..." }],
  "historicalEvents": [{ "when": "...", "label": "..." }],
  "conclusion": "...",
  "segments": [{ "index": 0, "text": "...", "role": "hook|explain|example|compare|conclusion" }]
}`,
  };
}
