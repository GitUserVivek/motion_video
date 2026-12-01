import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assetDiscovery } from '../services/asset.discovery.js';
import { buildStyleProfile } from '../services/asset.engine/style.js';
import { config } from '../config.js';

/**
 * End-to-end download path with a mocked Wikimedia API: provider result →
 * ranking → licence check → download → byte inspection → manifest → attribution.
 * No network is used and nothing is written outside a temp folder.
 */

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'edumotion-download-'));
const original = {
  providers: [...config.assets.providers],
  discoveryEnabled: config.assets.discoveryEnabled,
  autoAssetsDir: config.assets.autoAssetsDir,
  originalsDir: config.assets.originalsDir,
  cacheDir: config.assets.cacheDir,
  manifestPath: config.assets.manifestPath,
  searchCachePath: config.assets.searchCachePath,
  creditsPath: config.assets.creditsPath,
  licensePolicy: config.assets.licensePolicy,
};

const storage = config.storage as unknown as { resourcesDir: string; assetsDir: string };
const originalStorage = { resourcesDir: storage.resourcesDir, assetsDir: storage.assetsDir };

const assets = config.assets as unknown as {
  providers: string[];
  discoveryEnabled: boolean;
  autoAssetsDir: string;
  originalsDir: string;
  cacheDir: string;
  manifestPath: string;
  searchCachePath: string;
  creditsPath: string;
  licensePolicy: 'strict' | 'permissive';
};

/** A real PNG signature + IHDR, so the byte inspector sees a valid image. */
function png(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  buffer[24] = 8;
  buffer[25] = 6;
  return buffer;
}

const imageBytes = png(640, 480);
let imageFetches = 0;

function wikiResponse(title: string, license: string): unknown {
  return {
    query: {
      pages: {
        '1': {
          title,
          imageinfo: [
            {
              thumburl: `https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/640px-${path.basename(title)}.png`,
              mime: 'image/png',
              width: 800,
              height: 600,
              extmetadata: {
                LicenseShortName: { value: license },
                LicenseUrl: { value: 'https://creativecommons.org/licenses/by-sa/4.0/' },
                Artist: { value: 'Test Author' },
                ImageDescription: { value: 'A labelled medical diagram' },
              },
            },
          ],
        },
      },
    },
  };
}

function pagesFor(query: string): unknown {
  if (query === 'myocardium') return wikiResponse('File:Myocardium diagram.png', 'CC BY-SA 4.0');
  if (query === 'atrium') return wikiResponse('File:Atrium diagram.png', 'CC0 1.0');
  if (query === 'ventricle') return wikiResponse('File:Ventricle diagram.png', 'CC BY-NC 4.0');
  return { query: { pages: {} } };
}

vi.stubGlobal('fetch', async (input: unknown) => {
  const url = String(input);
  if (url.includes('commons.wikimedia.org/w/api.php')) {
    const parsed = new URL(url);
    return new Response(JSON.stringify(pagesFor(parsed.searchParams.get('gsrsearch') ?? '')), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  if (url.includes('upload.wikimedia.org')) {
    imageFetches++;
    if (url.includes('Atrium')) {
      // A provider outage or an HTML error page must never become an image.
      return new Response('<html>Not found</html>', { status: 200 });
    }
    return new Response(imageBytes, { status: 200 });
  }
  return new Response('not found', { status: 404 });
});

beforeAll(() => {
  storage.resourcesDir = path.join(root, 'resources');
  storage.assetsDir = path.join(root, 'assets');
  assets.providers = ['wikimedia'];
  assets.discoveryEnabled = true;
  assets.autoAssetsDir = path.join(root, 'resources', 'auto');
  assets.originalsDir = path.join(root, 'cache', 'originals');
  assets.cacheDir = path.join(root, 'cache');
  assets.manifestPath = path.join(root, 'cache', 'manifest.json');
  assets.searchCachePath = path.join(root, 'cache', 'search-cache.json');
  assets.creditsPath = path.join(root, 'resources', 'auto', 'CREDITS.txt');
  assets.licensePolicy = 'strict';
});

afterAll(() => {
  storage.resourcesDir = originalStorage.resourcesDir;
  storage.assetsDir = originalStorage.assetsDir;
  assets.providers = original.providers;
  assets.discoveryEnabled = original.discoveryEnabled;
  assets.autoAssetsDir = original.autoAssetsDir;
  assets.originalsDir = original.originalsDir;
  assets.cacheDir = original.cacheDir;
  assets.manifestPath = original.manifestPath;
  assets.searchCachePath = original.searchCachePath;
  assets.creditsPath = original.creditsPath;
  assets.licensePolicy = original.licensePolicy;
  vi.unstubAllGlobals();
  fs.rmSync(root, { recursive: true, force: true });
});

const style = buildStyleProfile({
  animationTheme: 'modern',
  analysis: { visualStyle: 'labelled scientific diagram', domain: 'biology' },
});

describe('download and licence pipeline', () => {
  it('downloads, inspects, records licence and reuses the cached file', async () => {
    const first = await assetDiscovery.ensureAssetsForQueries(['myocardium'], 1, {
      style,
      assetTypes: ['scientific_diagram'],
      preferredFormats: ['png', 'svg'],
    });
    expect(first.downloaded).toBe(1);
    expect(first.reused).toBe(0);

    const entry = assetDiscovery.getManifest().find((item) => item.id === 'File:Myocardium diagram.png');
    expect(entry).toBeDefined();
    expect(entry).toMatchObject({
      provider: 'wikimedia',
      format: 'png',
      width: 640,
      height: 480,
      transparent: true,
      author: 'Test Author',
      name: 'Myocardium diagram',
      sourceFileName: '640px-File:Myocardium diagram.png.png',
    });
    expect(entry?.licenseAssessment).toMatchObject({
      commercialUse: 'allowed',
      modification: 'allowed',
      attributionRequired: true,
    });
    expect(fs.existsSync(path.join(assets.autoAssetsDir, path.basename(entry!.relativePath)))).toBe(true);
    expect(fs.existsSync(assets.creditsPath)).toBe(true);

    const records = assetDiscovery.getAttribution([entry!.relativePath]);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      title: 'Myocardium diagram',
      creator: 'Test Author',
      provider: 'wikimedia',
      licenseName: 'CC BY-SA 4.0',
      attributionRequired: true,
    });
    expect(records[0]?.sourceUrl).toContain('commons.wikimedia.org/wiki/File:Myocardium');

    const description = assetDiscovery.describeAsset(entry!.relativePath);
    expect(description).toMatchObject({
      provider: 'wikimedia',
      licenseName: 'CC BY-SA 4.0',
      width: 640,
      height: 480,
    });

    const fetchesAfterFirst = imageFetches;
    const second = await assetDiscovery.ensureAssetsForQueries(['myocardium'], 1, { style });
    expect(second.reused).toBe(1);
    expect(second.downloaded).toBe(0);
    expect(imageFetches).toBe(fetchesAfterFirst);
  }, 30_000);

  it('skips a payload that is not an image', async () => {
    const summary = await assetDiscovery.ensureAssetsForQueries(['atrium'], 1, { style });
    expect(summary.downloaded).toBe(0);
    expect(summary.skipped).toBe(1);
    expect(
      assetDiscovery.getManifest().some((entry) => entry.id === 'File:Atrium diagram.png'),
    ).toBe(false);
  }, 30_000);

  it('refuses a non-commercial licence before downloading the file', async () => {
    const before = imageFetches;
    const summary = await assetDiscovery.ensureAssetsForQueries(['ventricle'], 1, { style });
    expect(summary.downloaded).toBe(0);
    expect(summary.skipped).toBe(1);
    expect(imageFetches).toBe(before);
    expect(
      assetDiscovery.getManifest().some((entry) => entry.id === 'File:Ventricle diagram.png'),
    ).toBe(false);
  }, 30_000);
});
