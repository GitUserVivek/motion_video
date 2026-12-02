import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, describe, expect, it } from 'vitest';
import type { StoryboardPlan } from '@edumotion/shared';
import { applyPinnedArtwork, planSceneAssetSlots } from '../services/storyboard.visuals.js';
import { deriveContentAnalysis } from '../services/content.analysis.js';
import { assetOptionsService, buildSceneCaptions } from '../services/asset.options.service.js';
import { resetAssetCache, resolveAssetById, type MatchedAsset } from '../services/asset.library.js';
import { scriptAssetPicksService } from '../services/script.asset.picks.js';
import { getDb } from '../db/db.js';
import { config } from '../config.js';

const pinnate: MatchedAsset = {
  id: 'auto/leaf-1a2b3c4d.svg',
  dataUrl: 'data:image/svg+xml;base64,PHN2Zy8+',
  tokens: ['leaf'],
};

describe('planSceneAssetSlots', () => {
  it('maps each required picture to the caption word it illustrates', () => {
    const caption = 'Leaves use sunlight and water to make glucose and oxygen.';
    const slots = planSceneAssetSlots(caption, undefined, 3);

    expect(slots).toHaveLength(3);
    expect(new Set(slots.map((slot) => slot.key)).size).toBe(3);
    for (const slot of slots) {
      expect(caption.toLowerCase()).toContain(slot.word.toLowerCase());
      expect(slot.why).toContain(slot.word);
      expect(slot.label.trim().length).toBeGreaterThan(0);
    }
  });

  it('uses the analysis key terms a scene actually names', () => {
    const caption = 'Leaves use sunlight and water to make glucose and oxygen.';
    const analysis = deriveContentAnalysis({ script: caption });
    const slots = planSceneAssetSlots(caption, analysis, 3);

    expect(slots.length).toBeGreaterThan(0);
    for (const slot of slots) {
      expect(caption.toLowerCase()).toContain(slot.word.toLowerCase());
    }
  });

  it('never returns more slots than requested', () => {
    const caption = 'The heart pumps blood through the body. Lungs add oxygen.';
    expect(planSceneAssetSlots(caption, undefined, 2)).toHaveLength(2);
    expect(planSceneAssetSlots('', undefined, 3)).toEqual([]);
  });
});

describe('buildSceneCaptions', () => {
  it('groups sentences into a few readable scenes', () => {
    const captions = buildSceneCaptions(
      'Photosynthesis makes food. Leaves catch sunlight. Water travels up the stem. ' +
        'Oxygen leaves the leaf. Glucose feeds the plant.',
    );

    expect(captions.length).toBeGreaterThan(1);
    expect(captions.length).toBeLessThanOrEqual(8);
    expect(captions.join(' ')).toContain('Glucose feeds the plant.');
  });
});

describe('asset options candidates', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'edumotion-options-'));
  // Config is typed readonly; the test only redirects the artwork roots at runtime.
  const storage = config.storage as { resourcesDir: string };
  const assets = config.assets as { discoveryEnabled: boolean };
  const originalResources = storage.resourcesDir;
  const originalDiscovery = assets.discoveryEnabled;

  afterAll(() => {
    storage.resourcesDir = originalResources;
    assets.discoveryEnabled = originalDiscovery;
    resetAssetCache();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('offers three distinct pictures per required slot from the local library', async () => {
    for (const name of ['leaf-1.svg', 'leaf-2.svg', 'leaf-3.svg', 'leaf-4.svg']) {
      fs.writeFileSync(path.join(tempRoot, name), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    }
    storage.resourcesDir = tempRoot;
    // The test stays offline: the local library already has enough artwork.
    assets.discoveryEnabled = false;
    resetAssetCache();

    const scenes = await assetOptionsService.getOptions('options-test-script', 'Leaf');
    const slot = scenes[0]?.slots[0];

    expect(slot?.label).toBe('Leaf');
    expect(slot?.candidates).toHaveLength(3);
    expect(new Set(slot?.candidates.map((candidate) => candidate.id)).size).toBe(3);
    expect(slot?.candidates.every((candidate) => candidate.source === 'library')).toBe(true);
    expect(slot?.candidates[0]?.previewUrl).toMatch(/^\/api\/assets\/leaf-\d\.svg$/);

    // Only indexed files resolve, so a path from the browser cannot escape.
    expect(resolveAssetById('leaf-1.svg')?.dataUrl).toMatch(/^data:image\/svg\+xml/);
    expect(resolveAssetById('../../etc/passwd')).toBeNull();
    expect(resolveAssetById('missing.svg')).toBeNull();
  });

  it('stores picks and resolves them for the render', () => {
    storage.resourcesDir = tempRoot;
    resetAssetCache();
    const scriptId = 'options-test-script-picks';

    try {
      scriptAssetPicksService.replace(scriptId, [{
        key: 'leaf',
        label: 'Leaf',
        icon: 'leaf',
        word: 'leaves',
        assetId: 'leaf-2.svg',
      }]);

      expect(scriptAssetPicksService.list(scriptId)).toHaveLength(1);
      const pins = scriptAssetPicksService.resolvedPins(scriptId);
      expect(pins.get('leaf')?.id).toBe('leaf-2.svg');
      expect(pins.get('leaves')?.dataUrl).toMatch(/^data:image\/svg\+xml/);
      expect(pins.get('unrelated')).toBeUndefined();
    } finally {
      getDb().prepare('DELETE FROM settings WHERE key = ?').run(`script_asset_picks:${scriptId}`);
    }
  });
});

describe('applyPinnedArtwork', () => {
  const storyboard: StoryboardPlan = {
    jobId: 'job-1',
    totalFrames: 300,
    fps: 30,
    audioDurationMs: 10_000,
    scenes: [
      {
        id: 'scene-1',
        startFrame: 0,
        endFrame: 300,
        component: 'BackgroundScene',
        props: {},
        children: [
          {
            component: 'ConceptDiagram',
            props: {
              items: [
                { icon: 'leaf', label: 'Leaf' },
                { icon: 'sun', label: 'Sun' },
              ],
            },
          },
        ],
      },
    ],
  };

  it('replaces the automatic choice for the matching tile only', () => {
    const result = applyPinnedArtwork(
      storyboard,
      new Map([['leaf', pinnate]]),
    );
    const diagram = result.storyboard.scenes[0]?.children?.[0];
    const items = diagram?.props['items'] as Array<Record<string, unknown>>;

    expect(items[0]?.['image']).toBe(pinnate.dataUrl);
    expect(items[1]?.['image']).toBeUndefined();
    expect(result.uses).toHaveLength(1);
    expect(result.uses[0]).toMatchObject({
      sceneIndex: 0,
      label: 'Leaf',
      asset: 'auto/leaf-1a2b3c4d.svg',
      source: 'downloaded',
    });
  });

  it('matches a pick made for “leaves” to a tile labelled “Leaf”', () => {
    const result = applyPinnedArtwork(storyboard, new Map([['leaves', pinnate]]));
    const items = result.storyboard.scenes[0]?.children?.[0]?.props['items'] as Array<Record<string, unknown>>;

    expect(items[0]?.['image']).toBe(pinnate.dataUrl);
    expect(result.uses).toHaveLength(1);
  });

  it('never replaces an image the user uploaded', () => {
    const withUpload: StoryboardPlan = {
      ...storyboard,
      scenes: [{
        ...storyboard.scenes[0]!,
        children: [{
          component: 'ConceptDiagram',
          props: {
            items: [{
              icon: 'leaf',
              label: 'Leaf',
              image: 'data:image/webp;base64,AAAA',
              imageSource: 'user',
            }],
          },
        }],
      }],
    };

    const result = applyPinnedArtwork(withUpload, new Map([['leaf', pinnate]]));
    const items = result.storyboard.scenes[0]?.children?.[0]?.props['items'] as Array<Record<string, unknown>>;

    expect(items[0]?.['image']).toBe('data:image/webp;base64,AAAA');
    expect(result.uses).toHaveLength(0);
  });
});
