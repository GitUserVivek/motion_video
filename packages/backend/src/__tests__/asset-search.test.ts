import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, describe, expect, it } from 'vitest';
import { resetAssetCache, searchAssetImages } from '../services/asset.library.js';
import { config } from '../config.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'edumotion-search-'));
const nested = path.join(root, 'diagrams');
fs.mkdirSync(nested, { recursive: true });
fs.writeFileSync(path.join(root, 'leaf-detail.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
fs.writeFileSync(path.join(nested, 'water-cycle.png'), 'png');
fs.writeFileSync(path.join(nested, 'cube-vertex.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
fs.writeFileSync(path.join(root, 'CREDITS.txt'), 'not artwork');

const storage = config.storage as { resourcesDir: string; assetsDir: string };
const original = { resourcesDir: storage.resourcesDir, assetsDir: storage.assetsDir };
storage.resourcesDir = root;
storage.assetsDir = path.join(root, 'missing');
resetAssetCache();

afterAll(() => {
  storage.resourcesDir = original.resourcesDir;
  storage.assetsDir = original.assetsDir;
  resetAssetCache();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('searchAssetImages', () => {
  it('finds files by their meaningful name tokens', () => {
    expect(searchAssetImages('leaf').map((asset) => asset.id)).toEqual([
      'leaf-detail.svg',
    ]);
    expect(searchAssetImages('water cycle').map((asset) => asset.id)).toEqual([
      'diagrams/water-cycle.png',
    ]);
    expect(searchAssetImages('vertex cube').map((asset) => asset.id)).toContain(
      'diagrams/cube-vertex.svg',
    );
  });

  it('ignores empty queries, non-images and unrelated words', () => {
    expect(searchAssetImages('')).toEqual([]);
    expect(searchAssetImages('zzz')).toEqual([]);
    expect(searchAssetImages('credits')).toEqual([]);
  });
});
