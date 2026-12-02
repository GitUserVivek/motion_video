import { describe, expect, it } from 'vitest';
import type { SceneChild } from '@edumotion/shared';
import { attachSceneArtwork, pruneGlyphFiller } from '../services/storyboard.visuals.js';

const PIXEL = 'data:image/png;base64,iVBORw0KGgo=';

function group(items: Array<Record<string, unknown>>): SceneChild {
  return {
    component: 'ObjectGroup',
    props: { items, layout: 'row', top: '60%', left: '25%' },
  } as SceneChild;
}

function object(props: Record<string, unknown>): SceneChild {
  return { component: 'EducationalObject', props } as SceneChild;
}

describe('pruneGlyphFiller', () => {
  it('drops a filler group when the scene has another visual', () => {
    const kept = pruneGlyphFiller([
      group([
        { type: 'book', label: 'sun icon' },
        { type: 'book', label: 'water droplet' },
        { type: 'book', label: 'CO2 molecule' },
      ]),
      { component: 'ConceptDiagram', props: { items: [] } } as SceneChild,
    ]);

    expect(kept.some((child) => child.component === 'ObjectGroup')).toBe(false);
  });

  it('keeps the group when it is the only visual, so the scene is not emptied', () => {
    const kept = pruneGlyphFiller([
      group([
        { type: 'book', label: 'sun icon' },
        { type: 'book', label: 'water droplet' },
        { type: 'book', label: 'CO2 molecule' },
      ]),
    ]);

    expect(kept).toHaveLength(1);
    expect(kept[0]?.component).toBe('ObjectGroup');
  });

  it('keeps illustrated items and removes the unillustrated ones', () => {
    const kept = pruneGlyphFiller([
      group([
        { type: 'sun', label: 'Sunlight', image: PIXEL },
        { type: 'water', label: 'Water', image: PIXEL },
        { type: 'book', label: 'CO2' },
      ]),
    ]);

    const items = kept[0]?.props['items'] as Array<Record<string, unknown>>;
    expect(items).toHaveLength(2);
    expect(items.map((item) => item['label'])).toEqual(['Sunlight', 'Water']);
  });

  it('drops an unlabelled object next to a real diagram but keeps a labelled one', () => {
    const kept = pruneGlyphFiller([
      object({ type: 'plant', image: PIXEL }),
      { component: 'ConceptDiagram', props: { items: [] } } as SceneChild,
    ]);
    expect(kept).toHaveLength(1);
    expect(kept[0]?.component).toBe('ConceptDiagram');

    const labelled = pruneGlyphFiller([
      object({ type: 'plant', label: 'Chlorophyll', image: PIXEL }),
      { component: 'ConceptDiagram', props: { items: [] } } as SceneChild,
    ]);
    expect(labelled).toHaveLength(2);
  });

  it('keeps a standalone object when it is the scene visual', () => {
    const kept = pruneGlyphFiller([object({ type: 'plant', image: PIXEL })]);
    expect(kept).toHaveLength(1);
  });
});

describe('attachSceneArtwork with an illustrated ObjectGroup', () => {
  it('keeps the pictures instead of falling back to book glyphs', async () => {
    const storyboard = {
      version: 1,
      fps: 30,
      width: 1080,
      height: 1920,
      totalFrames: 60,
      theme: 'educational',
      scenes: [
        {
          id: 'scene-1',
          startFrame: 0,
          endFrame: 60,
          component: 'BackgroundScene',
          props: {},
          children: [
            group([
              { type: 'sun', label: 'Sunlight', image: PIXEL },
              { type: 'water', label: 'Water', image: PIXEL },
            ]),
          ],
        },
      ],
    } as unknown as Parameters<typeof attachSceneArtwork>[0];

    const result = await attachSceneArtwork(storyboard);
    const children = result.storyboard.scenes[0]?.children ?? [];
    const groupChild = children.find((child) => child.component === 'ObjectGroup');

    expect(groupChild).toBeDefined();
    const items = groupChild?.props['items'] as Array<Record<string, unknown>>;
    expect(items).toHaveLength(2);
    expect(items.every((item) => item['image'] === PIXEL)).toBe(true);
  });
});
