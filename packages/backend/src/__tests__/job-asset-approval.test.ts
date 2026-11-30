import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, describe, expect, it } from 'vitest';
import type { StoryboardPlan } from '@edumotion/shared';
import {
  applyApprovedPicks,
  buildApprovalDoc,
  validateJobPicks,
} from '../services/job.asset.approval.js';
import { resetAssetCache } from '../services/asset.library.js';
import { config } from '../config.js';
import type { SceneAssetUse } from '../services/storyboard.visuals.js';

const storyboard: StoryboardPlan = {
  jobId: 'job-1',
  totalFrames: 120,
  fps: 30,
  audioDurationMs: 4000,
  scenes: [
    {
      id: 'scene-1',
      startFrame: 0,
      endFrame: 120,
      component: 'BackgroundScene',
      props: { theme: 'educational' },
      visualBrief: 'A leaf in sunlight',
      children: [
        {
          component: 'Subtitle',
          props: {
            entries: [{ index: 0, startMs: 0, endMs: 4000, text: 'Plants make food from sunlight.' }],
          },
        },
        {
          component: 'AnimatedDiagram',
          props: {
            items: [
              { icon: 'leaf', label: 'Leaf', position: { x: 0, y: 0 } },
              { icon: 'sun', label: 'Sun', position: { x: 0, y: 0 } },
            ],
          },
        },
      ],
    },
  ],
};

const uses: SceneAssetUse[] = [
  {
    sceneIndex: 0,
    label: 'Leaf',
    icon: 'leaf',
    asset: 'auto/leaf-9f9f.svg',
    source: 'downloaded',
  },
  {
    sceneIndex: 0,
    label: 'Sun',
    icon: 'sun',
    asset: null,
    source: 'builtin',
    rejected: [{ asset: 'auto/sun-1a1a.jpg', reason: 'shows something else' }],
  },
];

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'edumotion-approval-'));
const storage = config.storage as { resourcesDir: string };
const originalResources = storage.resourcesDir;
fs.mkdirSync(path.join(tempRoot, 'auto'), { recursive: true });
fs.writeFileSync(
  path.join(tempRoot, 'auto', 'leaf-chosen.svg'),
  '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>',
);
storage.resourcesDir = tempRoot;
resetAssetCache();

afterAll(() => {
  storage.resourcesDir = originalResources;
  resetAssetCache();
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

describe('buildApprovalDoc', () => {
  const doc = buildApprovalDoc({
    storyboard,
    uses,
    durationMs: 4000,
    subtitleSource: 'tts',
    audioPath: '/tmp/audio.wav',
  });

  it('creates one slot per scene tile and maps it to its storyboard location', () => {
    expect(doc.status).toBe('awaiting');
    const slots = doc.scenes[0]?.slots ?? [];
    expect(slots.map((slot) => slot.label)).toEqual(['Leaf', 'Sun']);
    expect(slots[0]?.target).toEqual({ childIndex: 1, kind: 'item', index: 0 });
    expect(slots[1]?.target).toEqual({ childIndex: 1, kind: 'item', index: 1 });
    expect(slots[0]?.autoAssetId).toBe('auto/leaf-9f9f.svg');
    expect(slots[1]?.autoAssetId).toBeNull();
    expect(slots[1]?.why).toContain('Plants make food from sunlight.');
  });

  it('offers the chosen file and the built-in glyph as explicit options', () => {
    const [leaf, sun] = doc.scenes[0]?.slots ?? [];
    expect(leaf?.candidates.map((candidate) => candidate.id)).toContain('auto/leaf-chosen.svg');
    // A slot with no library match still has an icon the board can draw.
    expect(sun?.icon).toBe('sun');
  });
});

describe('validateJobPicks', () => {
  const doc = buildApprovalDoc({
    storyboard,
    uses,
    durationMs: 4000,
    subtitleSource: 'tts',
    audioPath: '/tmp/audio.wav',
  });
  const keys = doc.scenes[0]?.slots.map((slot) => slot.key) ?? [];

  it('requires every slot to be confirmed', () => {
    const result = validateJobPicks(doc, [{ key: keys[0]!, assetId: null }]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('INCOMPLETE_ASSET_CHOICES');
  });

  it('accepts built-in icons and rejects unknown files or slots', () => {
    expect(validateJobPicks(doc, keys.map((key) => ({ key, assetId: null }))).ok).toBe(true);

    const invalid = validateJobPicks(doc, [
      { key: keys[0]!, assetId: 'auto/not-in-the-library.svg' },
      { key: keys[1]!, assetId: null },
    ]);
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.code).toBe('INVALID_ASSET');

    const unknown = validateJobPicks(doc, [...keys.map((key) => ({ key, assetId: null })), {
      key: 'scene-9:0:item:0',
      assetId: null,
    }]);
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.code).toBe('UNKNOWN_ASSET_SLOT');
  });
});

describe('applyApprovedPicks', () => {
  it('replaces the automatic picture and clears a slot switched to built-in', () => {
    const doc = buildApprovalDoc({
      storyboard,
      uses,
      durationMs: 4000,
      subtitleSource: 'tts',
      audioPath: '/tmp/audio.wav',
    });
    const keys = doc.scenes[0]?.slots.map((slot) => slot.key) ?? [];
    const applied = applyApprovedPicks(storyboard, {
      ...doc,
      status: 'confirmed',
      picks: [
        { key: keys[0]!, assetId: 'auto/leaf-chosen.svg' },
        { key: keys[1]!, assetId: null },
      ],
    });

    const items = applied.storyboard.scenes[0]?.children?.[1]?.props['items'] as
      | Array<Record<string, unknown>>
      | undefined;
    expect(String(items?.[0]?.['image'])).toMatch(/^data:image\/svg\+xml/);
    expect(items?.[0]?.['imageSource']).toBe('downloaded');
    expect(items?.[0]?.['imageAlt']).toBe('Leaf');
    expect(items?.[1]?.['image']).toBeUndefined();
    expect(applied.uses[0]).toMatchObject({
      asset: 'auto/leaf-chosen.svg',
      source: 'downloaded',
    });
    expect(applied.uses[1]).toMatchObject({ asset: null, source: 'builtin' });
  });
});
