import { describe, expect, it } from 'vitest';
import type { SceneChild, SceneInstruction, StoryboardPlan, SubtitleEntry } from '@edumotion/shared';
import { subtitleService } from '../services/subtitle.service.js';
import { validateSubtitles } from '../services/subtitle.validation.js';
import { validateLayout } from '../services/layout.validation.js';

const scenes = [
  { id: 'scene-1', startFrame: 0, endFrame: 30, fps: 30 },
  { id: 'scene-2', startFrame: 30, endFrame: 60, fps: 30 },
  { id: 'scene-3', startFrame: 60, endFrame: 90, fps: 30 },
];

describe('subtitleService.alignToScenes', () => {
  it('keeps a cue that crosses a cut whole, clipping only its display window', () => {
    const cues: SubtitleEntry[] = [
      { index: 0, startMs: 900, endMs: 2600, text: 'one two three four five six' },
    ];

    const aligned = subtitleService.alignToScenes(cues, scenes);
    const first = aligned.get('scene-1') ?? [];
    const second = aligned.get('scene-2') ?? [];
    const third = aligned.get('scene-3') ?? [];

    // 100 ms of the sentence remain in scene 1: a flash, so the scene that has
    // the rest of it shows the caption.
    expect(first).toHaveLength(0);
    expect(second).toHaveLength(1);
    expect(second[0]).toMatchObject({ startMs: 1000, endMs: 2000, text: 'one two three four five six' });
    expect(third).toHaveLength(1);
    expect(third[0]).toMatchObject({ startMs: 2000, endMs: 2600, text: 'one two three four five six' });
  });

  it('keeps word timings inside the scene window', () => {
    const cues: SubtitleEntry[] = [
      {
        index: 0,
        startMs: 700,
        endMs: 2200,
        text: 'alpha beta gamma delta',
        words: [
          { text: 'alpha', startMs: 700, endMs: 1100 },
          { text: 'beta', startMs: 1100, endMs: 1400 },
          { text: 'gamma', startMs: 1400, endMs: 1800 },
          { text: 'delta', startMs: 1800, endMs: 2200 },
        ],
      },
    ];

    const aligned = subtitleService.alignToScenes(cues, scenes);
    const first = aligned.get('scene-1')?.[0];
    const second = aligned.get('scene-2')?.[0];

    // The text stays whole; the highlight follows the words spoken on screen.
    expect(first?.text).toBe('alpha beta gamma delta');
    expect(second?.text).toBe('alpha beta gamma delta');
    expect(first?.words?.map((word) => word.text)).toEqual(['alpha']);
    expect(second?.words?.map((word) => word.text)).toEqual(['beta', 'gamma']);
    expect(first?.words?.[0]?.endMs).toBeLessThanOrEqual(1000);
  });

  it('clips overlapping measured cues before they reach validation', () => {
    const cues: SubtitleEntry[] = [
      { index: 0, startMs: 0, endMs: 6000, text: 'first caption' },
      { index: 1, startMs: 5500, endMs: 11000, text: 'second caption' },
    ];

    const normalized = subtitleService.normalizeCueTimeline(cues);

    expect(normalized).toHaveLength(2);
    expect(normalized[0]?.endMs).toBe(5500);
    expect(normalized[1]?.startMs).toBe(5500);
    expect(normalized.every((cue, index) =>
      index === 0 || cue.startMs >= (normalized[index - 1]?.endMs ?? 0) - 1,
    )).toBe(true);
  });

  it('splits a long Marathi sentence into readable cues without dropping words', () => {
    const sentence = 'प्रकाशसंश्लेषण हे पाणी, कार्बन डायऑक्साइड आणि सूर्यप्रकाश यांचा वापर करून वनस्पती आपले भोजन तयार करण्याची प्रक्रिया आहे.';
    const cues = subtitleService.splitLongCues([
      { index: 0, startMs: 0, endMs: 12_000, text: sentence },
    ]);

    expect(cues.length).toBeGreaterThan(1);
    expect(cues.every((cue) => cue.text.split(/\s+/).length <= 7)).toBe(true);
    expect(cues.every((cue) => cue.endMs > cue.startMs)).toBe(true);
    expect(cues.map((cue) => cue.text).join(' ').replace(/\s+/g, ' ')).toBe(sentence);
    for (const cue of cues.slice(0, -1)) {
      expect(cue.text.trim()).not.toMatch(/(?:आणि|व|पण|म्हणून|कारण)$/u);
    }
  });

  it('moves a scene boundary onto a nearby caption edge', () => {
    const shifted = subtitleService.snapSceneBoundaries(
      [
        { id: 'scene-1', startFrame: 0, endFrame: 120, component: 'BackgroundScene', props: {} },
        { id: 'scene-2', startFrame: 120, endFrame: 240, component: 'BackgroundScene', props: {} },
      ],
      [
        { index: 0, startMs: 100, endMs: 5350, text: 'first cue' },
        { index: 1, startMs: 5350, endMs: 9500, text: 'second cue' },
      ],
      30,
    );

    expect(shifted.shifted).toBe(1);
    expect(shifted.scenes[0]?.endFrame).toBe(161);
    expect(shifted.scenes[1]?.startFrame).toBe(161);
  });

  it('allows the same caption in two scenes only while it is not painted twice', () => {
    const storyboard: StoryboardPlan = {
      jobId: 'subtitle-fixture',
      totalFrames: 90,
      fps: 30,
      audioDurationMs: 3000,
      scenes: [
        {
          id: 'scene-1',
          startFrame: 0,
          endFrame: 30,
          component: 'BackgroundScene',
          props: {},
          children: [{
            component: 'Subtitle',
            props: { entries: [{ index: 0, startMs: 900, endMs: 1000, text: 'a sentence continues' }] },
          }],
        },
        {
          id: 'scene-2',
          startFrame: 30,
          endFrame: 60,
          component: 'BackgroundScene',
          props: {},
          children: [{
            component: 'Subtitle',
            props: { entries: [{ index: 0, startMs: 1000, endMs: 2000, text: 'a sentence continues' }] },
          }],
        },
      ],
    };

    expect(validateSubtitles(storyboard, 3000)).toEqual([]);

    // The same text painted at the same time in two places is still blocking.
    const duplicated: StoryboardPlan = {
      ...storyboard,
      scenes: storyboard.scenes.map((scene) => ({
        ...scene,
        children: [{
          component: 'Subtitle' as const,
          props: { entries: [{ index: 0, startMs: 1000, endMs: 2000, text: 'a sentence continues' }] },
        }],
      })),
    };
    const issues = validateSubtitles(duplicated, 3000);
    expect(issues.some((issue) => issue.severity === 'blocking' && /twice/.test(issue.message))).toBe(true);
  });

  it('warns only when a cut sentence is not continued by the next scene', () => {
    const subtitle = (text: string, startMs: number, endMs: number): SceneChild => ({
      component: 'Subtitle',
      props: { entries: [{ index: 0, startMs, endMs, text }] },
    });
    const scene = (id: string, children: SceneChild[]): SceneInstruction => ({
      id,
      startFrame: 0,
      endFrame: 60,
      component: 'BackgroundScene',
      props: {},
      children,
    });
    const plan = (scenes: SceneInstruction[]): StoryboardPlan => ({
      jobId: 'continuity-fixture',
      totalFrames: 180,
      fps: 30,
      audioDurationMs: 6000,
      scenes,
    });

    const continued = validateLayout(
      plan([
        scene('scene-1', [subtitle('हवेत ऑक्सिजन मुक्त होते,', 0, 2000)]),
        scene('scene-2', [subtitle('आणि वनस्पतींना ऊर्जा मिळते.', 2000, 4000)]),
      ]),
      1080,
      1920,
    );
    expect(continued.filter((issue) => /Caption/.test(issue.message))).toEqual([]);

    const orphaned = validateLayout(
      plan([
        scene('scene-1', [subtitle('पानांमध्ये असलेला क्लोरोफिल सूर्यप्रकाश शोषून', 0, 2000)]),
        scene('scene-2', [{ component: 'AnimatedText', props: { text: 'ग्लूकोज' } }]),
      ]),
      1080,
      1920,
    );
    expect(orphaned.some((issue) => /next scene does not continue/.test(issue.message))).toBe(true);
  });

  it('leaves a cue wholly inside one scene untouched', () => {
    const cue: SubtitleEntry = { index: 0, startMs: 1200, endMs: 1800, text: 'inside' };
    const aligned = subtitleService.alignToScenes([cue], scenes);
    expect(aligned.get('scene-2')).toEqual([cue]);
    expect(aligned.get('scene-1')).toEqual([]);

    for (const entries of aligned.values()) {
      for (let i = 1; i < entries.length; i++) {
        expect(entries[i]?.startMs).toBeGreaterThanOrEqual((entries[i - 1]?.endMs ?? 0) - 1);
      }
    }
  });
});
