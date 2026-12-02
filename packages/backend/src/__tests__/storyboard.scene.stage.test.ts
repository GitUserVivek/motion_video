import { afterEach, describe, expect, it, vi } from 'vitest';
import { llmService } from '../services/llm.service.js';
import type { ContentOutline } from '../storyboard/stages/content-understanding.schema.js';
import { runScenePlanningStage } from '../storyboard/stages/scene-planning.stage.js';

const outline: ContentOutline = {
  topic: 'Profit and loss',
  domain: 'business studies',
  audience: 'students',
  learningObjectives: ['Tell profit from loss'],
  concepts: [{ name: 'profit', definition: 'revenue above costs' }],
  entities: [],
  processes: [],
  comparisons: [],
  examples: [],
  facts: [],
  historicalEvents: [],
  conclusion: 'Compare both numbers.',
  segments: [
    { index: 0, text: 'Profit and loss are the two results of a business.', role: 'hook' },
    { index: 1, text: 'A profit means revenue is higher than costs.', role: 'explain' },
    { index: 2, text: 'A loss means costs are higher than revenue.', role: 'explain' },
    { index: 3, text: 'The owner compares both numbers before deciding.', role: 'conclusion' },
  ],
};

function reply(value: unknown): never {
  return {
    text: JSON.stringify(value),
    durationMs: 900,
    inputTokens: 700,
    outputTokens: 180,
    stopReason: 'eogToken',
  } as never;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('runScenePlanningStage', () => {
  it('assigns an unassigned segment to the scene that precedes it', async () => {
    vi.spyOn(llmService, 'chatWithMeta').mockResolvedValue(reply({
      scenes: [
        { id: 'scene-1', purpose: 'hook', title: 'Two results', segmentIndexes: [0], keyConcepts: ['profit'], objective: 'introduce' },
        // Segment 1 is missing on purpose.
        { id: 'scene-2', purpose: 'explain', title: 'Loss', segmentIndexes: [2], keyConcepts: ['loss'], objective: 'explain loss' },
        { id: 'scene-3', purpose: 'ending', title: 'Compare', segmentIndexes: [3], keyConcepts: [], objective: 'conclude' },
      ],
    }));

    const result = await runScenePlanningStage({
      jobId: 'job-scene-1',
      outline,
      audioDurationMs: 20_000,
      fps: 30,
      language: 'en',
    });

    const covered = result.scenes.flatMap((scene) => scene.segmentIndexes);
    expect(covered).toEqual([0, 1, 2, 3]);
    // The missing segment joins the scene that started before it, so the
    // narration order is unchanged.
    expect(result.scenes[0]?.segmentIndexes).toEqual([0, 1]);
    expect(result.policy.join(' ')).toMatch(/segment 1 was unassigned/i);
  });

  it('renames duplicate scene ids so later stages cannot collide', async () => {
    vi.spyOn(llmService, 'chatWithMeta').mockResolvedValue(reply({
      scenes: [
        { id: 'scene-1', purpose: 'hook', title: 'A', segmentIndexes: [0], keyConcepts: [], objective: '' },
        { id: 'scene-1', purpose: 'explain', title: 'B', segmentIndexes: [1, 2], keyConcepts: [], objective: '' },
        { id: 'scene-1', purpose: 'ending', title: 'C', segmentIndexes: [3], keyConcepts: [], objective: '' },
      ],
    }));

    const result = await runScenePlanningStage({
      jobId: 'job-scene-2',
      outline,
      audioDurationMs: 20_000,
      fps: 30,
      language: 'en',
    });

    const ids = result.scenes.map((scene) => scene.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(result.policy.join(' ')).toMatch(/duplicate scene id/i);
  });

  it('allocates contiguous frames that cover the whole video', async () => {
    vi.spyOn(llmService, 'chatWithMeta').mockResolvedValue(reply({
      scenes: [
        { id: 'scene-1', purpose: 'hook', title: 'Two results', segmentIndexes: [0, 1], keyConcepts: [], objective: '' },
        { id: 'scene-2', purpose: 'ending', title: 'Compare', segmentIndexes: [2, 3], keyConcepts: [], objective: '' },
      ],
    }));

    const result = await runScenePlanningStage({
      jobId: 'job-scene-3',
      outline,
      audioDurationMs: 10_000,
      fps: 30,
      language: 'en',
    });

    const totalFrames = 300;
    expect(result.scenes[0]?.startFrame).toBe(0);
    expect(result.scenes[result.scenes.length - 1]?.endFrame).toBe(totalFrames);
    for (const scene of result.scenes) {
      expect(scene.durationFrames).toBe(scene.endFrame - scene.startFrame);
      expect(scene.durationFrames).toBeGreaterThan(0);
    }
    for (let index = 0; index < result.scenes.length - 1; index++) {
      expect(result.scenes[index]?.endFrame).toBe(result.scenes[index + 1]?.startFrame);
    }
  });

  it('keeps narration proportional: a longer segment gets more frames', async () => {
    const longOutline: ContentOutline = {
      ...outline,
      segments: [
        { index: 0, text: 'Short introduction.', role: 'hook' },
        { index: 1, text: 'A much longer explanation that keeps going and going with detail after detail so it clearly deserves more screen time than the greeting.', role: 'explain' },
      ],
    };

    vi.spyOn(llmService, 'chatWithMeta').mockResolvedValue(reply({
      scenes: [
        { id: 'scene-1', purpose: 'hook', title: 'Intro', segmentIndexes: [0], keyConcepts: [], objective: '' },
        { id: 'scene-2', purpose: 'ending', title: 'Detail', segmentIndexes: [1], keyConcepts: [], objective: '' },
      ],
    }));

    const result = await runScenePlanningStage({
      jobId: 'job-scene-4',
      outline: longOutline,
      audioDurationMs: 30_000,
      fps: 30,
      language: 'en',
    });

    expect(result.scenes[1]!.durationFrames).toBeGreaterThan(result.scenes[0]!.durationFrames);
  });
});
