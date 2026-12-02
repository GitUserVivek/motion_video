import { config } from '../../config.js';
import { zodToGbnfSchema } from '../contracts/schema-to-gbnf.js';
import { allocateSceneFrames, type AllocatedScene } from '../pipeline/frames.js';
import { runStage } from '../pipeline/retry.js';
import type { ContentOutline } from './content-understanding.schema.js';
import { buildScenePlanningPrompt } from './scene-planning.prompt.js';
import {
  ScenePlanSchema,
  type ScenePlan,
  type ScenePurpose,
} from './scene-planning.schema.js';
import { logStageNote } from './stage.logger.js';

/**
 * Stage 2: scene planning.
 *
 * The model groups narration segments into scenes; TypeScript guarantees the
 * two properties the rest of the pipeline depends on:
 *
 *   1. every narration segment belongs to exactly one scene, in order — a
 *      dropped segment would silently disappear from the video;
 *   2. every scene has contiguous frames that add up to `totalFrames`, derived
 *      from narration length, never from a model-authored frame number.
 */

export interface PlannedScene {
  id: string;
  purpose: ScenePurpose;
  title: string;
  keyConcepts: string[];
  objective: string;
  segmentIndexes: number[];
  narration: string;
  startFrame: number;
  endFrame: number;
  durationFrames: number;
}

export interface ScenePlanningResult {
  scenes: PlannedScene[];
  policy: string[];
  attempts: number;
  repaired: boolean;
}

/** Keep only in-range, unique, ascending indexes; first occurrence wins. */
function sanitizeIndexes(indexes: number[], segmentCount: number): number[] {
  const seen = new Set<number>();
  const clean: number[] = [];
  for (const raw of indexes) {
    if (!Number.isInteger(raw)) continue;
    if (raw < 0 || raw >= segmentCount) continue;
    if (seen.has(raw)) continue;
    seen.add(raw);
    clean.push(raw);
  }
  return clean.sort((a, b) => a - b);
}

export function repairCoverage(
  plan: ScenePlan,
  segmentCount: number,
): { scenes: Array<{ entry: ScenePlan['scenes'][number]; indexes: number[] }>; fixes: string[] } {
  const fixes: string[] = [];
  const entries = plan.scenes
    .map((entry) => ({ entry, indexes: sanitizeIndexes(entry.segmentIndexes, segmentCount) }))
    .filter((candidate) => candidate.indexes.length > 0)
    .sort((a, b) => (a.indexes[0] ?? 0) - (b.indexes[0] ?? 0));

  if (entries.length !== plan.scenes.length) {
    fixes.push(`dropped ${plan.scenes.length - entries.length} scene(s) with no valid segment`);
  }

  const assigned = new Set(entries.flatMap((candidate) => candidate.indexes));
  const missing = Array.from({ length: segmentCount }, (_, index) => index)
    .filter((index) => !assigned.has(index));

  for (const index of missing) {
    // Attach an unassigned segment to the scene that most recently started
    // before it, so narration order is preserved.
    let target = entries[0];
    for (const candidate of entries) {
      if ((candidate.indexes[0] ?? 0) <= index) target = candidate;
    }
    if (!target) break;
    target.indexes.push(index);
    target.indexes.sort((a, b) => a - b);
    assigned.add(index);
    fixes.push(`segment ${index} was unassigned and joined ${target.entry.id}`);
  }

  // A scene's segments must not interleave with another scene's.
  for (let index = 1; index < entries.length; index++) {
    const previous = entries[index - 1];
    const current = entries[index];
    if (!previous || !current) continue;
    const overlap = current.indexes.filter((value) =>
      previous.indexes.some((previousValue) => previousValue > value),
    );
    if (overlap.length > 0) {
      for (const value of overlap) {
        previous.indexes.push(value);
      }
      current.indexes = current.indexes.filter((value) => !overlap.includes(value));
      previous.indexes.sort((a, b) => a - b);
      fixes.push(`segment(s) ${overlap.join(', ')} moved back into ${previous.entry.id}`);
    }
  }

  const ordered = entries.filter((candidate) => candidate.indexes.length > 0);
  if (ordered.length === 0) {
    const fallback = {
      entry: {
        id: 'scene-1',
        purpose: 'explain' as const,
        title: 'Lesson',
        segmentIndexes: Array.from({ length: segmentCount }, (_, index) => index),
        keyConcepts: [],
        objective: '',
      },
      indexes: Array.from({ length: segmentCount }, (_, index) => index),
    };
    fixes.push('no usable scene survived; the whole narration became one scene');
    return { scenes: [fallback], fixes };
  }

  return { scenes: ordered, fixes };
}

export interface ScenePlanningInput {
  jobId: string;
  outline: ContentOutline;
  audioDurationMs: number;
  fps: number;
  language: string;
  isCancelled?: () => boolean;
}

export async function runScenePlanningStage(
  input: ScenePlanningInput,
): Promise<ScenePlanningResult> {
  const segmentCount = input.outline.segments.length;
  const run = await runStage<ScenePlan>({
    stage: 'scene-planning',
    jobId: input.jobId,
    attempts: config.storyboard.stageAttempts,
    temperature: config.storyboard.temperatures.scenePlan,
    maxTokens: config.storyboard.maxTokens.scenePlan,
    timeoutMs: config.storyboard.stageTimeoutMs,
    jsonSchema: zodToGbnfSchema(ScenePlanSchema),
    schema: ScenePlanSchema,
    buildPrompt: (_attempt, repair) => buildScenePlanningPrompt({
      outline: input.outline,
      audioSeconds: input.audioDurationMs / 1000,
      fps: input.fps,
      language: input.language,
      repair,
    }),
    ...(input.isCancelled ? { isCancelled: input.isCancelled } : {}),
  });

  const { scenes: covered, fixes } = repairCoverage(run.value, segmentCount);
  for (const fix of fixes) logStageNote(fix);

  // Scene ids are the join key for every later stage, so a duplicate is renamed
  // rather than allowed to overwrite another scene's visuals.
  const seenIds = new Set<string>();
  for (const candidate of covered) {
    let id = candidate.entry.id.trim() || 'scene';
    if (seenIds.has(id)) {
      let suffix = 2;
      while (seenIds.has(`${id}-${suffix}`)) suffix++;
      const renamed = `${id}-${suffix}`;
      fixes.push(`duplicate scene id ${id} renamed to ${renamed}`);
      id = renamed;
    }
    seenIds.add(id);
    candidate.entry = { ...candidate.entry, id };
  }

  const totalFrames = Math.max(1, Math.ceil((input.audioDurationMs / 1000) * input.fps));

  // Narration length, not the model's estimate, decides how long a scene is.
  const withNarration = covered.map(({ entry, indexes }) => {
    const narration = indexes
      .map((index) => input.outline.segments[index]?.text ?? '')
      .join(' ')
      .trim();
    return {
      entry,
      indexes,
      narration,
      weight: Math.max(1, narration.length),
    };
  });

  const allocationResult = allocateSceneFrames({
    scenes: withNarration.map((item) => ({ id: item.entry.id, weight: item.weight })),
    totalFrames,
    fps: input.fps,
    minSceneFrames: config.storyboard.minSceneFrames,
    maxSceneSeconds: config.storyboard.maxSceneSeconds,
  });
  const allocation: AllocatedScene[] = allocationResult.scenes;
  for (const note of allocationResult.policy) logStageNote(note);

  const frameById = new Map(allocation.map((scene) => [scene.id, scene]));

  const scenes: PlannedScene[] = withNarration.map((item) => {
    const frames = frameById.get(item.entry.id);
    return {
      id: item.entry.id,
      purpose: item.entry.purpose,
      title: item.entry.title,
      keyConcepts: item.entry.keyConcepts,
      objective: item.entry.objective,
      segmentIndexes: item.indexes,
      narration: item.narration,
      startFrame: frames?.startFrame ?? 0,
      endFrame: frames?.endFrame ?? totalFrames,
      durationFrames: frames?.durationFrames ?? totalFrames,
    };
  });

  return {
    scenes,
    policy: [...fixes, ...allocationResult.policy],
    attempts: run.attempts.length,
    repaired: run.repaired || fixes.length > 0,
  };
}
