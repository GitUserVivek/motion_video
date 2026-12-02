/**
 * Deterministic frame allocation.
 *
 * The model decides what the scenes are; this decides where they sit on the
 * timeline. Frame arithmetic was the part of the old single prompt that failed
 * most often ("four scenes of at least 60 frames" cannot fit in 150 frames), so
 * it is not a model responsibility any more.
 *
 * Contract:
 *   - first scene starts at frame 0, last scene ends at `totalFrames`;
 *   - scenes are contiguous, no gaps, no overlaps;
 *   - every scene is at least one frame, and at least `minSceneFrames` unless
 *     the video is too short for that (the reduction is reported in `policy`).
 */

export interface FramePlanScene {
  id: string;
  /** Relative narration weight; character counts are fine. */
  weight: number;
}

export interface FramePlanInput {
  scenes: FramePlanScene[];
  totalFrames: number;
  fps: number;
  /** Preferred shortest scene, e.g. 24 frames at 30 fps. */
  minSceneFrames: number;
  /** Soft longest scene; longer scenes are reported for the caption splitter. */
  maxSceneSeconds: number;
}

export interface AllocatedScene {
  id: string;
  startFrame: number;
  endFrame: number;
  durationFrames: number;
}

export interface FrameAllocation {
  scenes: AllocatedScene[];
  /** Policy decisions made because the constraints did not fit, for the log. */
  policy: string[];
}

function largestRemainder(weights: number[], total: number): number[] {
  const sum = weights.reduce((acc, weight) => acc + weight, 0);
  if (sum <= 0) return weights.map(() => Math.floor(total / weights.length));

  const exact = weights.map((weight) => (weight / sum) * total);
  const floors = exact.map((value) => Math.floor(value));
  let remainder = total - floors.reduce((acc, value) => acc + value, 0);

  const order = exact
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index);

  for (const entry of order) {
    if (remainder <= 0) break;
    floors[entry.index] = (floors[entry.index] ?? 0) + 1;
    remainder--;
  }
  return floors;
}

/**
 * Lift scenes below the minimum by taking frames from the longest scene that can
 * spare them. Returns false when no scene can donate, which means the minimum
 * itself is infeasible for this video length.
 */
function enforceMinimum(durations: number[], minimum: number): boolean {
  for (let guard = 0; guard < durations.length * 2; guard++) {
    const shortIndex = durations.findIndex((duration) => duration < minimum);
    if (shortIndex === -1) return true;

    const needed = minimum - (durations[shortIndex] ?? 0);
    const donors = durations
      .map((duration, index) => ({ index, spare: duration - minimum }))
      .filter((entry) => entry.index !== shortIndex && entry.spare > 0 && (durations[entry.index] ?? 0) > minimum)
      .sort((a, b) => b.spare - a.spare);

    if (donors.length === 0) return false;

    let remaining = needed;
    for (const donor of donors) {
      if (remaining <= 0) break;
      const take = Math.min(remaining, donor.spare);
      durations[donor.index] = (durations[donor.index] ?? 0) - take;
      durations[shortIndex] = (durations[shortIndex] ?? 0) + take;
      remaining -= take;
    }
    if (remaining > 0) return false;
  }
  return durations.every((duration) => duration >= minimum);
}

export function allocateSceneFrames(input: FramePlanInput): FrameAllocation {
  const policy: string[] = [];
  const totalFrames = Math.max(1, Math.floor(input.totalFrames));
  const scenes = input.scenes.filter((scene) => scene.weight >= 0);

  if (scenes.length === 0) {
    return {
      scenes: [{ id: 'scene-1', startFrame: 0, endFrame: totalFrames, durationFrames: totalFrames }],
      policy: ['no scenes were planned; one scene covers the whole narration'],
    };
  }

  // A minimum that cannot fit is lowered explicitly instead of producing an
  // invalid timeline: 30 fps / 5 s is 150 frames, so "4 scenes of 60 frames" is
  // not a plan, it is an arithmetic error.
  let minimum = Math.max(1, Math.min(input.minSceneFrames, Math.floor(totalFrames / scenes.length)));
  if (minimum < input.minSceneFrames) {
    policy.push(
      `shortest scene lowered from ${input.minSceneFrames} to ${minimum} frame(s) ` +
        `to fit ${scenes.length} scene(s) into ${totalFrames} frames`,
    );
  }

  let durations = largestRemainder(
    scenes.map((scene) => (Number.isFinite(scene.weight) && scene.weight > 0 ? scene.weight : 1)),
    totalFrames,
  );

  // `largestRemainder` gives every scene at least one frame only when there are
  // at least as many frames as scenes; a pathological input is repaired here.
  durations = durations.map((duration) => Math.max(1, duration));

  while (!enforceMinimum(durations, minimum) && minimum > 1) {
    minimum = Math.max(1, Math.floor(minimum / 2));
    policy.push(`shortest scene lowered to ${minimum} frame(s) because the narration is too short`);
  }

  // Rounding guard: keep the total exact after clamping.
  let drift = totalFrames - durations.reduce((acc, duration) => acc + duration, 0);
  if (drift !== 0) {
    const target = drift > 0
      ? durations.indexOf(Math.max(...durations))
      : durations.indexOf(Math.max(...durations));
    if (target >= 0) {
      durations[target] = Math.max(1, (durations[target] ?? 0) + drift);
    }
    drift = totalFrames - durations.reduce((acc, duration) => acc + duration, 0);
    if (drift !== 0) {
      const last = durations.length - 1;
      durations[last] = Math.max(1, (durations[last] ?? 0) + drift);
    }
  }

  const maxFrames = Math.max(1, Math.round(input.maxSceneSeconds * input.fps));
  let cursor = 0;
  const allocated: AllocatedScene[] = scenes.map((scene, index) => {
    const duration = durations[index] ?? 1;
    const startFrame = cursor;
    const endFrame = startFrame + duration;
    cursor = endFrame;
    return { id: scene.id, startFrame, endFrame, durationFrames: duration };
  });

  // The last scene always ends on the final frame, even after the repairs above.
  const last = allocated[allocated.length - 1];
  if (last && last.endFrame !== totalFrames) {
    last.endFrame = totalFrames;
    last.durationFrames = last.endFrame - last.startFrame;
    if (last.durationFrames < 1) {
      last.startFrame = Math.max(0, totalFrames - 1);
      last.durationFrames = totalFrames - last.startFrame;
    }
  }

  for (const scene of allocated) {
    if (scene.durationFrames > maxFrames) {
      policy.push(
        `${scene.id} is ${scene.durationFrames} frames (> ${maxFrames}); ` +
          'the caption splitter subdivides it before rendering',
      );
    }
  }

  return { scenes: allocated, policy };
}
