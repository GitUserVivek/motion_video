import { describe, expect, it } from 'vitest';
import type {
  ContentAnalysis,
  SceneChild,
  SceneInstruction,
  StoryboardPlan,
} from '@edumotion/shared';
import { repairSceneScreens } from '../services/storyboard.screens.js';
import { validateLayout } from '../services/layout.validation.js';

const analysis = {
  topic: 'Faces, edges, and vertices in 3D shapes',
  domain: 'mathematics',
  keyTerms: [
    { term: 'face', meaning: 'a flat surface you can touch' },
    { term: 'edge', meaning: 'the line where two faces meet' },
    { term: 'vertex', meaning: 'a corner where edges meet' },
  ],
} as unknown as ContentAnalysis;

function subtitle(text: string): SceneChild {
  return {
    component: 'Subtitle',
    props: { entries: [{ index: 0, startMs: 0, endMs: 2600, text }] },
  };
}

function scene(
  id: string,
  startFrame: number,
  endFrame: number,
  purpose: string,
  children: SceneChild[],
): SceneInstruction {
  return {
    id,
    startFrame,
    endFrame,
    component: 'BackgroundScene',
    props: { theme: 'educational' },
    purpose,
    children,
  };
}

function plan(scenes: SceneInstruction[]): StoryboardPlan {
  return { jobId: 'job-1', totalFrames: 600, fps: 30, audioDurationMs: 20000, scenes };
}

/** The shape of output/solar-test-001, where most scenes rendered empty. */
function solarPlan(): StoryboardPlan {
  return plan([
    scene('scene-1', 0, 150, 'hook', [
      { component: 'AnimatedText', props: { text: 'A dynamic 3D model of a cube rotating' } },
      subtitle('Have you ever wondered how 3D shapes'),
    ]),
    scene('scene-2', 150, 300, 'Definition of Face', [
      { component: 'AnimatedText', props: { text: 'A flat, transparent square with a violet background' } },
      { component: 'AnnotatedCallout', props: { palette: 'violet', pattern: 'dots', startFrame: 4 } },
      subtitle('A face is a flat surface you can touch, like the side of a cube.'),
    ]),
    scene('scene-3', 300, 450, 'recap', [
      { component: 'SummaryScene', props: { palette: 'mint', pattern: 'waves', startFrame: 4 } },
      subtitle('edges, and vertices that can be counted step by step.'),
    ]),
    scene('scene-4', 450, 600, 'ending', [
      {
        component: 'EndScreen',
        props: {
          title: 'Have you ever wondered how 3D shapes are',
          subtitle: 'In short: Understanding these parts helps in designing everything from buildings',
          kicker: 'RECAP',
        },
      },
      subtitle('Understanding these parts helps in designing everything from buildings to video games.'),
    ]),
  ]);
}

describe('repairSceneScreens', () => {
  it('replaces a heading that describes the artwork with the scene idea', () => {
    const { storyboard } = repairSceneScreens(solarPlan(), { analysis, language: 'en' });
    const titles = storyboard.scenes.map((entry) =>
      entry.children?.find((child) => child.component === 'AnimatedText')?.props['text'],
    );

    expect(titles[0]).toBe('Faces, Edges, and Vertices');
    expect(titles[1]).toBe('Definition of Face');
  });

  it('fills an annotated callout that was planned with only a palette', () => {
    const { storyboard } = repairSceneScreens(solarPlan(), { analysis, language: 'en' });
    const callout = storyboard.scenes[1]?.children?.find(
      (child) => child.component === 'AnnotatedCallout',
    );

    expect(callout?.props['subject']).toBe('square');
    const points = callout?.props['points'] as Array<{ label: string; detail?: string }>;
    expect(points).toHaveLength(1);
    expect(points[0]?.label).toBe('Face');
    expect(points[0]?.detail).toBe('a flat surface you can touch');
  });

  it('fills a recap that was planned with no points', () => {
    const { storyboard } = repairSceneScreens(solarPlan(), { analysis, language: 'en' });
    const summary = storyboard.scenes[2]?.children?.find(
      (child) => child.component === 'SummaryScene',
    );

    expect(summary?.props['title']).toBe('In short');
    const points = summary?.props['points'] as string[];
    expect(points).toHaveLength(3);
    expect(points[0]).toBe('Face: a flat surface you can touch');
  });

  it('gives the closing card the topic and a complete sentence', () => {
    const { storyboard } = repairSceneScreens(solarPlan(), { analysis, language: 'en' });
    const end = storyboard.scenes[3]?.children?.find(
      (child) => child.component === 'EndScreen',
    );

    expect(end?.props['title']).toBe('Faces, Edges, and Vertices');
    // The closing sentence is complete; the old card cut it after nine words.
    expect(end?.props['subtitle']).toBe(
      'Understanding these parts helps in designing everything from buildings to video games.',
    );
  });

  it('drops a callout the scene has nothing to annotate', () => {
    const empty = plan([
      scene('scene-1', 0, 100, 'explain', [
        { component: 'AnnotatedCallout', props: { palette: 'teal', pattern: 'none' } },
        subtitle('like the line where two walls connect.'),
      ]),
      scene('scene-2', 100, 600, 'ending', [
        { component: 'EndScreen', props: { title: 'Thanks', subtitle: 'Bye' } },
      ]),
    ]);

    const { storyboard, fixes } = repairSceneScreens(empty, { analysis, language: 'en' });
    expect(
      storyboard.scenes[0]?.children?.some((child) => child.component === 'AnnotatedCallout'),
    ).toBe(false);
    expect(fixes.join(' ')).toContain('nothing to annotate');
  });

  it('draws concept tiles with their geometry glyph instead of a stock photo', () => {
    const { storyboard } = repairSceneScreens(
      plan([
        scene('scene-1', 0, 300, 'explain', [
          {
            component: 'ConceptDiagram',
            props: {
              items: [
                { icon: 'book', label: 'Edges', image: 'data:image/png;base64,AAA', imageAlt: 'graph' },
                { icon: 'book', label: 'Part' },
              ],
            },
          },
          { component: 'ProcessFlow', props: { steps: [{ label: 'vertices.' }] } },
        ]),
        scene('scene-2', 300, 600, 'ending', [
          { component: 'EndScreen', props: { title: 'Thanks', subtitle: 'Bye' } },
        ]),
      ]),
      { analysis, language: 'en' },
    );

    const diagram = storyboard.scenes[0]?.children?.find(
      (child) => child.component === 'ConceptDiagram',
    );
    const items = diagram?.props['items'] as Array<Record<string, unknown>>;
    expect(items).toHaveLength(1);
    expect(items[0]?.['icon']).toBe('edge');
    expect(items[0]?.['image']).toBeUndefined();

    const flow = storyboard.scenes[0]?.children?.find(
      (child) => child.component === 'ProcessFlow',
    );
    const steps = flow?.props['steps'] as Array<Record<string, unknown>>;
    expect(steps[0]?.['iconName']).toBe('vertex');
  });
});

describe('validateLayout screen checks', () => {
  it('blocks the empty callout, empty recap and artwork-describing title', () => {
    const issues = validateLayout(solarPlan(), 1080, 1920);
    const messages = issues.map((issue) => issue.message).join('\n');

    expect(messages).toContain('AnnotatedCallout has no points or content');
    expect(messages).toContain('SummaryScene has no points');
    expect(messages).toContain('Title describes the artwork instead of the idea');
  });
});
