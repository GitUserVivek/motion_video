import type { StoryboardPlan, SubtitleEntry } from '@edumotion/shared';

export interface SubtitleIssue {
  sceneId?: string;
  severity: 'blocking' | 'warning';
  message: string;
}

function sceneEntries(storyboard: StoryboardPlan): Map<string, SubtitleEntry[]> {
  const map = new Map<string, SubtitleEntry[]>();
  for (const scene of storyboard.scenes) {
    const entries = (scene.children ?? [])
      .filter((child) => child.component === 'Subtitle')
      .flatMap((child) => (Array.isArray(child.props['entries'])
        ? (child.props['entries'] as SubtitleEntry[])
        : []));
    map.set(scene.id, entries);
  }
  return map;
}

/**
 * Validate caption placement after scene injection.
 *
 * A cue may legitimately appear in two neighbouring scenes: when the picture
 * cuts while a sentence is being spoken, both scenes show that sentence for
 * their own part of it. That is only a defect when the two copies cover the
 * same frames (the caption would be painted twice). Overlapping cues inside one
 * scene and timestamps outside the audio remain blocking.
 */
export function validateSubtitles(
  storyboard: StoryboardPlan,
  audioDurationMs: number,
): SubtitleIssue[] {
  const issues: SubtitleIssue[] = [];
  const byScene = sceneEntries(storyboard);
  const seen = new Map<string, Array<{ sceneId: string; startMs: number; endMs: number }>>();

  for (const [sceneId, entries] of byScene) {
    const sorted = [...entries].sort((a, b) => a.startMs - b.startMs);

    for (let i = 0; i < sorted.length; i++) {
      const cue = sorted[i];
      if (!cue) continue;
      if (!Number.isFinite(cue.startMs) || !Number.isFinite(cue.endMs) || cue.endMs <= cue.startMs) {
        issues.push({ sceneId, severity: 'blocking', message: `Invalid subtitle range: ${cue.text}` });
      }
      if (cue.startMs < 0 || cue.endMs > audioDurationMs + 1) {
        issues.push({
          sceneId,
          severity: 'blocking',
          message: `Subtitle "${cue.text}" is outside the audio duration.`,
        });
      }

      const previous = sorted[i - 1];
      if (previous && cue.startMs < previous.endMs - 1) {
        issues.push({
          sceneId,
          severity: 'blocking',
          message: `Overlapping captions: "${previous.text}" and "${cue.text}".`,
        });
      }

      const key = cue.text.trim().toLowerCase();
      if (key.length > 0) {
        const places = seen.get(key) ?? [];
        const overlap = places.find(
          (place) =>
            place.sceneId !== sceneId
            && cue.startMs < place.endMs - 1
            && place.startMs < cue.endMs - 1,
        );
        if (overlap) {
          issues.push({
            sceneId,
            severity: 'blocking',
            message: `Caption is shown twice at the same time (also in ${overlap.sceneId}): "${cue.text}".`,
          });
        }
        places.push({ sceneId, startMs: cue.startMs, endMs: cue.endMs });
        seen.set(key, places);
      }
    }
  }

  return issues;
}
