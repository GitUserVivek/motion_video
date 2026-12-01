import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, describe, expect, it } from 'vitest';
import { collectJobArtwork } from '../services/job.artwork.js';
import type { SceneAssetUse } from '../services/storyboard.visuals.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'edumotion-job-artwork-'));
const sources = path.join(root, 'library');
fs.mkdirSync(path.join(sources, 'auto'), { recursive: true });
const leafPath = path.join(sources, 'auto', 'leaf-1a2b.svg');
const sunPath = path.join(sources, 'auto', 'sun-3c4d.jpg');
fs.writeFileSync(leafPath, '<svg xmlns="http://www.w3.org/2000/svg"/>');
fs.writeFileSync(sunPath, 'sun-bytes');

const resolve = (id: string): { filePath: string; ext: string } | null => {
  if (id === 'auto/leaf-1a2b.svg') return { filePath: leafPath, ext: '.svg' };
  if (id === 'auto/sun-3c4d.jpg') return { filePath: sunPath, ext: '.jpg' };
  return null;
};

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('collectJobArtwork', () => {
  it('copies used artwork into assets/accepted and rejected candidates separately', () => {
    const jobDir = path.join(root, 'job-1');
    const uses: SceneAssetUse[] = [
      {
        sceneIndex: 0,
        label: 'Leaf',
        icon: 'leaf',
        asset: 'auto/leaf-1a2b.svg',
        source: 'downloaded',
        rejected: [{ asset: 'auto/sun-3c4d.jpg', reason: 'shows something else' }],
      },
      {
        sceneIndex: 1,
        label: 'Sun',
        icon: 'sun',
        asset: null,
        source: 'builtin',
        rejected: [{ asset: 'auto/sun-3c4d.jpg', reason: 'shows something else' }],
      },
    ];

    const result = collectJobArtwork(uses, path.join(jobDir, 'assets'), resolve);

    expect(result.accepted).toEqual([
      { asset: 'auto/leaf-1a2b.svg', file: 'assets/accepted/leaf-1a2b.svg' },
    ]);
    expect(result.rejected).toEqual([{
      asset: 'auto/sun-3c4d.jpg',
      file: 'assets/rejected/sun-3c4d.jpg',
      reason: 'shows something else',
    }]);
    expect(fs.readFileSync(path.join(jobDir, result.accepted[0]!.file), 'utf-8'))
      .toContain('<svg');
    expect(fs.readFileSync(path.join(jobDir, result.rejected[0]!.file), 'utf-8'))
      .toBe('sun-bytes');
    expect(result.missing).toEqual([]);
  });

  it('copies a reused file once and reports files that no longer exist', () => {
    const jobDir = path.join(root, 'job-2');
    const uses: SceneAssetUse[] = [
      { sceneIndex: 0, label: 'Leaf', icon: 'leaf', asset: 'auto/leaf-1a2b.svg', source: 'downloaded' },
      { sceneIndex: 1, label: 'Leaf', icon: 'leaf', asset: 'auto/leaf-1a2b.svg', source: 'downloaded' },
      {
        sceneIndex: 2,
        label: 'Water',
        icon: 'water',
        asset: null,
        source: 'builtin',
        rejected: [{ asset: 'auto/gone-9999.png', reason: 'vision rejected' }],
      },
    ];

    const result = collectJobArtwork(uses, path.join(jobDir, 'assets'), resolve);

    expect(result.accepted).toHaveLength(1);
    expect(result.rejected).toHaveLength(0);
    expect(result.missing).toEqual(['auto/gone-9999.png']);
    expect(fs.readdirSync(path.join(jobDir, 'assets', 'accepted'))).toEqual(['leaf-1a2b.svg']);
    expect(fs.existsSync(path.join(jobDir, 'assets', 'rejected'))).toBe(false);
  });

  it('does not treat a file rejected for one tile but used for another as rejected', () => {
    const jobDir = path.join(root, 'job-3');
    const uses: SceneAssetUse[] = [
      {
        sceneIndex: 0,
        label: 'Leaf',
        icon: 'leaf',
        asset: 'auto/leaf-1a2b.svg',
        source: 'downloaded',
        rejected: [{ asset: 'auto/leaf-1a2b.svg', reason: 'considered earlier' }],
      },
    ];

    const result = collectJobArtwork(uses, path.join(jobDir, 'assets'), resolve);
    expect(result.accepted).toHaveLength(1);
    expect(result.rejected).toHaveLength(0);
  });
});
