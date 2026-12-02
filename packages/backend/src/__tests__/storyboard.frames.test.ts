import { describe, expect, it } from 'vitest';
import { allocateSceneFrames } from '../storyboard/pipeline/frames.js';

const FPS = 30;

function scenes(count: number, weights?: number[]) {
  return Array.from({ length: count }, (_, index) => ({
    id: `scene-${index + 1}`,
    weight: weights?.[index] ?? 100,
  }));
}

function expectValidTimeline(totalFrames: number, allocation: ReturnType<typeof allocateSceneFrames>) {
  const list = allocation.scenes;
  expect(list.length).toBeGreaterThan(0);
  expect(list[0]?.startFrame).toBe(0);
  expect(list[list.length - 1]?.endFrame).toBe(totalFrames);

  for (const scene of list) {
    expect(scene.durationFrames).toBe(scene.endFrame - scene.startFrame);
    expect(scene.durationFrames).toBeGreaterThan(0);
  }
  for (let index = 0; index < list.length - 1; index++) {
    expect(list[index]?.endFrame).toBe(list[index + 1]?.startFrame);
  }
}

describe('allocateSceneFrames', () => {
  const cases: Array<{ label: string; seconds: number; sceneCount: number }> = [
    { label: '1 s', seconds: 1, sceneCount: 1 },
    { label: '5 s', seconds: 5, sceneCount: 3 },
    { label: '10 s', seconds: 10, sceneCount: 4 },
    { label: '30 s', seconds: 30, sceneCount: 6 },
    { label: '60 s', seconds: 60, sceneCount: 8 },
    { label: 'long 3 min', seconds: 180, sceneCount: 10 },
  ];

  for (const testCase of cases) {
    it(`produces a contiguous timeline for ${testCase.label}`, () => {
      const totalFrames = testCase.seconds * FPS;
      const allocation = allocateSceneFrames({
        scenes: scenes(testCase.sceneCount),
        totalFrames,
        fps: FPS,
        minSceneFrames: 24,
        maxSceneSeconds: 8,
      });

      expectValidTimeline(totalFrames, allocation);
    });
  }

  it('gives a longer narration segment more frames', () => {
    const totalFrames = 900;
    const allocation = allocateSceneFrames({
      scenes: scenes(3, [100, 400, 100]),
      totalFrames,
      fps: FPS,
      minSceneFrames: 24,
      maxSceneSeconds: 20,
    });

    const [first, second, third] = allocation.scenes;
    expect(second!.durationFrames).toBeGreaterThan(first!.durationFrames);
    expect(second!.durationFrames).toBeGreaterThan(third!.durationFrames);
    expectValidTimeline(totalFrames, allocation);
  });

  it('supports a single-scene video', () => {
    const allocation = allocateSceneFrames({
      scenes: scenes(1),
      totalFrames: 450,
      fps: FPS,
      minSceneFrames: 24,
      maxSceneSeconds: 8,
    });

    expect(allocation.scenes).toHaveLength(1);
    expect(allocation.scenes[0]).toMatchObject({ startFrame: 0, endFrame: 450, durationFrames: 450 });
  });

  it('lowers an impossible minimum instead of producing an invalid timeline', () => {
    // 5 s at 30 fps is 150 frames: four scenes of 60 frames cannot exist.
    const allocation = allocateSceneFrames({
      scenes: scenes(4),
      totalFrames: 150,
      fps: FPS,
      minSceneFrames: 60,
      maxSceneSeconds: 8,
    });

    expectValidTimeline(150, allocation);
    expect(allocation.policy.join(' ')).toMatch(/shortest scene lowered/i);
    expect(Math.min(...allocation.scenes.map((scene) => scene.durationFrames))).toBeLessThan(60);
  });

  it('reports a scene over the soft maximum for the caption splitter', () => {
    const allocation = allocateSceneFrames({
      scenes: scenes(1),
      totalFrames: 900,
      fps: FPS,
      minSceneFrames: 24,
      maxSceneSeconds: 8,
    });

    expect(allocation.policy.join(' ')).toMatch(/caption splitter/i);
  });

  it('falls back to one scene when nothing was planned', () => {
    const allocation = allocateSceneFrames({
      scenes: [],
      totalFrames: 300,
      fps: FPS,
      minSceneFrames: 24,
      maxSceneSeconds: 8,
    });

    expect(allocation.scenes).toEqual([
      { id: 'scene-1', startFrame: 0, endFrame: 300, durationFrames: 300 },
    ]);
  });
});
