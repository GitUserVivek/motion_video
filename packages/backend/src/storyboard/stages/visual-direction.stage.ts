import type { ContentAnalysis } from '@edumotion/shared';
import { config } from '../../config.js';
import {
  collectSceneAssetQueries,
  normalizeAssetQueries,
  resolveSceneAssetQueries,
} from '../contracts/asset-query.rules.js';
import { zodToGbnfSchema } from '../contracts/schema-to-gbnf.js';
import { runStage } from '../pipeline/retry.js';
import type { ContentOutline } from './content-understanding.schema.js';
import { logStageNote } from './stage.logger.js';
import { StageError } from './stage.types.js';
import { buildVisualDirectionPrompt, type VisualDirectionScene } from './visual-direction.prompt.js';
import {
  VisualDirectionSchema,
  type SceneVisualDirection,
} from './visual-direction.schema.js';

/**
 * Stage 3: visual direction.
 *
 * Runs once per scene, after stage 2 has decided the scene boundaries. It
 * describes the picture and picks a visual pattern; it never picks a component,
 * writes props or touches frame numbers. Searches are cleaned by
 * `contracts/asset-query.rules.ts` and handed over in the existing
 * `scene.assetQueries` field, so asset discovery is unchanged.
 */

export interface VisualDirectionInput {
  jobId: string;
  sceneId: string;
  scene: VisualDirectionScene;
  outline: ContentOutline;
  analysis?: ContentAnalysis | null;
  theme: string;
  language: string;
  isCancelled?: () => boolean;
}

export interface VisualDirectionResult {
  sceneId: string;
  direction: SceneVisualDirection;
  /** Searches for the existing `scene.assetQueries` field. */
  assetQueries: string[];
  attempts: number;
  repaired: boolean;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function uniqueStrings(raw: unknown, limit: number): string[] {
  const seen = new Set<string>();
  const values: string[] = [];
  for (const value of asStringArray(raw)) {
    const trimmed = value.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    values.push(trimmed);
    if (values.length >= limit) break;
  }
  return values;
}

/**
 * Deterministic repair of a reply that parsed but did not validate: clamp the
 * arrays, drop duplicates and refill missing key terms from the scene's own
 * concepts. Enum and string errors are left to the model's repair attempt —
 * guessing a palette or a pattern would hide a real disagreement.
 */
export function repairDirection(
  parsed: unknown,
  fallbackTerms: string[],
  subject: string,
): SceneVisualDirection | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const source = parsed as Record<string, unknown>;
  const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

  const keyTerms = uniqueStrings(
    [...asStringArray(source['keyTerms']), ...fallbackTerms],
    3,
  );
  if (keyTerms.length < 2) return null;

  const assetQueries = normalizeAssetQueries(
    [...asStringArray(source['assetQueries']), ...keyTerms],
    subject,
  );
  if (assetQueries.length === 0) return null;

  const palette = text(source['suggestedPalette']);
  const candidate = {
    visualBrief: text(source['visualBrief']),
    primaryVisual: text(source['primaryVisual']),
    supportingVisual: text(source['supportingVisual']),
    keyTerms,
    assetQueries,
    visualRelationships: uniqueStrings(source['visualRelationships'], 3),
    recommendedVisualPattern: source['recommendedVisualPattern'],
    ...(palette ? { suggestedPalette: palette } : {}),
    backgroundPattern: source['backgroundPattern'],
    visualComplexity: source['visualComplexity'],
  };

  const parsedCandidate = VisualDirectionSchema.safeParse(candidate);
  return parsedCandidate.success ? parsedCandidate.data : null;
}

export async function runVisualDirectionStage(
  input: VisualDirectionInput,
): Promise<VisualDirectionResult> {
  const subject = input.analysis?.topic ?? input.outline.topic;
  const fallbackTerms = [
    ...input.scene.keyConcepts,
    ...input.outline.concepts.map((concept) => concept.name),
  ];

  const run = await runStage<SceneVisualDirection>({
    stage: 'visual-direction',
    jobId: input.jobId,
    sceneId: input.sceneId,
    attempts: config.storyboard.stageAttempts,
    temperature: config.storyboard.temperatures.visual,
    maxTokens: config.storyboard.maxTokens.visual,
    timeoutMs: config.storyboard.stageTimeoutMs,
    jsonSchema: zodToGbnfSchema(VisualDirectionSchema),
    schema: VisualDirectionSchema,
    buildPrompt: (_attempt, repair) =>
      buildVisualDirectionPrompt({
        scene: input.scene,
        outline: input.outline,
        theme: input.theme,
        language: input.language,
        repair,
      }),
    ...(input.isCancelled ? { isCancelled: input.isCancelled } : {}),
    repair: (parsed) => {
      const repaired = repairDirection(parsed, fallbackTerms, subject);
      return repaired
        ? { value: repaired, note: 'clamped visual direction to the scene contract' }
        : null;
    },
  });

  const resolved = resolveSceneAssetQueries(
    {
      sceneId: input.sceneId,
      keyTerms: run.value.keyTerms,
      assetQueries: run.value.assetQueries,
      primaryVisual: run.value.primaryVisual,
    },
    input.analysis,
  );
  for (const note of resolved.notes) logStageNote(note);

  return {
    sceneId: input.sceneId,
    direction: run.value,
    assetQueries: resolved.queries,
    attempts: run.attempts.length,
    repaired: run.repaired,
  };
}

/** Run stages in order with a bounded number of scenes in flight. */
async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;

  const workers = Array.from(
    { length: Math.min(Math.max(1, limit), items.length) },
    async () => {
      for (;;) {
        const index = next++;
        const item = items[index];
        if (!item || index >= items.length) return;
        results[index] = await fn(item);
      }
    },
  );

  await Promise.all(workers);
  return results;
}

/**
 * Stage 3 for every scene.
 *
 * Concurrency only schedules the model calls; deduplicating searches happens
 * after every reply is in, so the result does not depend on which scene
 * finished first. The input order is preserved.
 */
export async function runVisualDirectionStages(
  inputs: VisualDirectionInput[],
  limit = config.storyboard.maxParallelScenes,
): Promise<VisualDirectionResult[]> {
  if (inputs.length === 0) return [];

  const results = await mapWithConcurrency(inputs, limit, async (input) => {
    if (input.isCancelled?.()) {
      throw new StageError({
        stage: 'visual-direction',
        kind: 'cancelled',
        message: 'Visual direction cancelled before the scene started',
        sceneId: input.sceneId,
        attempts: 0,
      });
    }
    return runVisualDirectionStage(input);
  });

  const analysis = inputs[0]?.analysis ?? null;
  const deduped = collectSceneAssetQueries(
    results.map((result) => ({
      sceneId: result.sceneId,
      keyTerms: result.direction.keyTerms,
      assetQueries: result.direction.assetQueries,
      primaryVisual: result.direction.primaryVisual,
    })),
    analysis,
  );

  return results.map((result) => ({
    ...result,
    assetQueries: deduped.get(result.sceneId) ?? result.assetQueries,
  }));
}
