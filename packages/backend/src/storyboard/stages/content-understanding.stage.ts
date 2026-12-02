import {
  ContentAnalysisSchema,
  type ContentAnalysis,
  type ContentClaim,
  type ContentKeyTerm,
} from '@edumotion/shared';
import { config } from '../../config.js';
import { runStage } from '../pipeline/retry.js';
import { zodToGbnfSchema } from '../contracts/schema-to-gbnf.js';
import { buildContentUnderstandingPrompt } from './content-understanding.prompt.js';
import { ContentOutlineSchema, type ContentOutline } from './content-understanding.schema.js';
import { logStageNote } from './stage.logger.js';

/**
 * Stage 1: understand the narration.
 *
 * The model produces the outline; TypeScript owns two things it is reliable at:
 * splitting the narration into segments when the model's segmentation does not
 * cover it, and deleting any stated fact whose value does not appear in the
 * narration. The second one is the check that keeps a "helpful" example from
 * becoming an invented statistic downstream.
 */

/** Sentence-ish units, keeping the narration's own punctuation. */
export function splitNarrationSegments(script: string): string[] {
  const lines = script
    .split(/\n+/)
    .flatMap((line) => line.split(/(?<=[.!?।॥])\s+/))
    .map((part) => part.trim())
    .filter(Boolean);

  return lines.length > 0 ? lines : [script.trim()].filter(Boolean);
}

function normalize(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

/** A fact is only kept when its value is literally in the narration. */
function keepSupportedFacts(outline: ContentOutline, script: string): {
  outline: ContentOutline;
  dropped: number;
} {
  const haystack = normalize(script);
  const kept = outline.facts.filter((fact) => {
    const value = normalize(fact.value);
    return value.length > 0 && haystack.includes(value);
  });

  return {
    outline: kept.length === outline.facts.length ? outline : { ...outline, facts: kept },
    dropped: outline.facts.length - kept.length,
  };
}

/**
 * The scene plan may only group segments that are actually in the narration.
 * When the model paraphrases or drops one, the deterministic split is used
 * instead: a missing sentence here would silently cut it from the video.
 */
function ensureSegments(outline: ContentOutline, script: string): {
  outline: ContentOutline;
  rebuilt: boolean;
} {
  const sentences = splitNarrationSegments(script);
  const joined = normalize(outline.segments.map((segment) => segment.text).join(' '));
  const uncovered = sentences.filter((sentence) => !joined.includes(normalize(sentence)));

  if (outline.segments.length > 0 && uncovered.length === 0) {
    return { outline, rebuilt: false };
  }

  return {
    outline: {
      ...outline,
      segments: sentences.map((text, index) => ({
        index,
        text,
        role: index === 0
          ? 'hook' as const
          : index === sentences.length - 1 && sentences.length > 1
            ? 'conclusion' as const
            : 'explain' as const,
      })),
    },
    rebuilt: true,
  };
}

/**
 * Map the outline onto the project's `ContentAnalysis`, which every downstream
 * consumer (asset search, validation, the script formatter) already reads. The
 * narration stays the source of truth; the provided analysis only contributes
 * fields this stage does not produce (research sources, notes).
 */
export function analysisFromOutline(
  outline: ContentOutline,
  script: string,
  provided?: ContentAnalysis,
): ContentAnalysis {
  const scriptLower = normalize(script);

  const termNames = [
    ...outline.concepts.map((concept) => concept.name),
    ...outline.entities.map((entity) => entity.name),
    ...outline.comparisons.flatMap((comparison) => [comparison.left, comparison.right]),
  ];
  const seen = new Set<string>();
  const keyTerms: ContentKeyTerm[] = [];
  for (const name of termNames) {
    const term = name.trim();
    if (!term || seen.has(normalize(term))) continue;
    // A term the narration never says cannot be a key term: it would drive
    // asset search toward something the video does not talk about.
    if (!scriptLower.includes(normalize(term))) continue;
    seen.add(normalize(term));
    const definition = outline.concepts.find(
      (concept) => normalize(concept.name) === normalize(term),
    )?.definition;
    keyTerms.push({
      term,
      meaning: definition ?? '',
      synonyms: [],
      visualCandidates: [term],
    });
    if (keyTerms.length >= 8) break;
  }

  const claims: ContentClaim[] = outline.facts.map((fact) => ({
    text: fact.text,
    kind: fact.kind,
    value: fact.value,
    status: scriptLower.includes(normalize(fact.value)) ? 'supported' as const : 'unverified' as const,
    note: 'Stated in the narration.',
  }));

  return ContentAnalysisSchema.parse({
    topic: outline.topic,
    domain: outline.domain,
    subtopics: outline.concepts.map((concept) => concept.name).slice(0, 6),
    audience: outline.audience || provided?.audience || 'curious learners',
    learningObjectives: outline.learningObjectives,
    keyTerms,
    claims,
    visualStyle: provided?.visualStyle ?? 'clean educational illustration',
    exampleIdeas: outline.examples,
    researchNeeded: provided?.researchNeeded ?? false,
    researchNotes: provided?.researchNotes ?? [],
    sources: provided?.sources ?? [],
    confidence: Math.max(provided?.confidence ?? 0, 0.7),
  });
}

export interface ContentUnderstandingInput {
  jobId: string;
  script: string;
  language: string;
  analysis?: ContentAnalysis;
  isCancelled?: () => boolean;
}

export interface ContentUnderstandingResult {
  outline: ContentOutline;
  analysis: ContentAnalysis;
  attempts: number;
  repaired: boolean;
}

export async function runContentUnderstandingStage(
  input: ContentUnderstandingInput,
): Promise<ContentUnderstandingResult> {
  const schema = ContentOutlineSchema;

  const run = await runStage<ContentOutline>({
    stage: 'content-understanding',
    jobId: input.jobId,
    attempts: config.storyboard.stageAttempts,
    temperature: config.storyboard.temperatures.understanding,
    maxTokens: config.storyboard.maxTokens.understanding,
    timeoutMs: config.storyboard.stageTimeoutMs,
    jsonSchema: zodToGbnfSchema(schema),
    schema,
    buildPrompt: (_attempt, repair) => buildContentUnderstandingPrompt({
      script: input.script,
      language: input.language,
      ...(input.analysis ? { analysis: input.analysis } : {}),
      repair,
    }),
    ...(input.isCancelled ? { isCancelled: input.isCancelled } : {}),
  });

  const { outline: supported, dropped } = keepSupportedFacts(run.value, input.script);
  const { outline, rebuilt } = ensureSegments(supported, input.script);

  if (dropped > 0) {
    logStageNote(`Dropped ${dropped} outline fact(s) that the narration never states`);
  }
  if (rebuilt) {
    logStageNote('Rebuilt narration segments from the script (the reply did not cover it)');
  }

  return {
    outline,
    analysis: analysisFromOutline(outline, input.script, input.analysis),
    attempts: run.attempts.length,
    repaired: run.repaired || dropped > 0 || rebuilt,
  };
}
