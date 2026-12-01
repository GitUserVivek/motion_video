import { afterEach, describe, expect, it } from 'vitest';
import {
  flaticonProvider,
  resetFlaticonTokenCache,
  searchFlaticon,
} from '../services/asset.engine/providers/flaticon.js';
import { pexelsCandidates, pexelsProvider, searchPexels } from '../services/asset.engine/providers/pexels.js';
import type { ProviderFetchJson } from '../services/asset.engine/providers/base.js';
import {
  searchUnsplash,
  trackUnsplashDownload,
  unsplashCandidates,
} from '../services/asset.engine/providers/unsplash.js';

interface Call {
  url: string;
  init?: RequestInit;
}

function mockFetchJson(
  routes: Array<{ match: string; body: unknown }>,
): { fetchJson: ProviderFetchJson; calls: Call[] } {
  const calls: Call[] = [];
  const fetchJson = (async <T,>(url: string, init?: RequestInit): Promise<T | null> => {
    calls.push({ url, init });
    const route = routes.find((entry) => url.includes(entry.match));
    return (route?.body ?? null) as T | null;
  }) as ProviderFetchJson;
  return { fetchJson, calls };
}

afterEach(() => {
  resetFlaticonTokenCache();
});

describe('Pexels adapter', () => {
  it('makes no request without an API key', async () => {
    const { fetchJson, calls } = mockFetchJson([]);
    expect(await searchPexels({ query: 'heart', limit: 4, apiKey: '', fetchJson })).toEqual([]);
    expect(calls).toHaveLength(0);
    expect(pexelsProvider.requiresCredentials).toBe(true);
  });

  it('maps the documented response into candidates with licence and credit', async () => {
    const { fetchJson, calls } = mockFetchJson([
      {
        match: 'api.pexels.com/v1/search',
        body: {
          photos: [
            {
              id: 42,
              width: 1200,
              height: 800,
              url: 'https://www.pexels.com/photo/heart-42/',
              photographer: 'Ada Lovelace',
              alt: 'Human heart model',
              src: { large: 'https://images.pexels.com/photos/42/heart.jpg' },
            },
            {
              id: 43,
              url: 'https://www.pexels.com/photo/bad-43/',
              // Untrusted host must be skipped.
              src: { large: 'https://evil.example.com/43.jpg' },
            },
          ],
        },
      },
    ]);

    const results = await searchPexels({ query: 'heart anatomy', limit: 4, apiKey: 'secret', fetchJson });
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      provider: 'pexels',
      id: '42',
      format: 'jpg',
      width: 1200,
      height: 800,
      author: 'Ada Lovelace',
      sourceUrl: 'https://www.pexels.com/photo/heart-42/',
      transparent: false,
    });
    expect(results[0]?.license.name).toBe('Pexels License');
    expect(results[0]?.license.attribution).toContain('Ada Lovelace');
    expect(calls[0]?.url).toContain('orientation=landscape');
    expect((calls[0]?.init?.headers as Record<string, string>).Authorization).toBe('secret');
  });

  it('drops http and non-image URLs', () => {
    expect(
      pexelsCandidates(
        [
          { id: 1, src: { large: 'http://images.pexels.com/a.jpg' } },
          { id: 2, src: { large: 'https://images.pexels.com/a.html' } },
        ],
        4,
      ),
    ).toEqual([]);
  });
});

describe('Unsplash adapter', () => {
  it('uses Client-ID auth and keeps the photographer credit', async () => {
    const { fetchJson, calls } = mockFetchJson([
      {
        match: 'api.unsplash.com/search/photos',
        body: {
          results: [
            {
              id: 'abc',
              width: 1600,
              height: 900,
              alt_description: 'heart diagram illustration',
              urls: { regular: 'https://images.unsplash.com/photo-1?w=1080' },
              links: {
                html: 'https://unsplash.com/photos/abc',
                download_location: 'https://api.unsplash.com/photos/abc/download',
              },
              user: { name: 'Grace Hopper' },
            },
          ],
        },
      },
    ]);

    const results = await searchUnsplash({ query: 'heart', limit: 4, apiKey: 'key', fetchJson });
    expect(results).toHaveLength(1);
    expect(results[0]?.license.name).toBe('Unsplash License');
    expect(results[0]?.license.attribution).toBe('Photo by Grace Hopper on Unsplash');
    expect(results[0]?.downloadLocation).toBe('https://api.unsplash.com/photos/abc/download');
    expect((calls[0]?.init?.headers as Record<string, string>).Authorization).toBe('Client-ID key');
  });

  it('pings only the real Unsplash download endpoint', async () => {
    const { fetchJson, calls } = mockFetchJson([]);
    await trackUnsplashDownload('https://example.com/track', 'key', fetchJson);
    expect(calls).toHaveLength(0);

    await trackUnsplashDownload('https://api.unsplash.com/photos/abc/download', 'key', fetchJson);
    expect(calls).toHaveLength(1);
    expect((calls[0]?.init?.headers as Record<string, string>).Authorization).toBe('Client-ID key');
  });

  it('does nothing without a key', async () => {
    const { fetchJson, calls } = mockFetchJson([]);
    expect(await searchUnsplash({ query: 'x', limit: 2, apiKey: '', fetchJson })).toEqual([]);
    expect(calls).toHaveLength(0);
    expect(unsplashCandidates([], 2)).toEqual([]);
  });
});

describe('Flaticon adapter', () => {
  it('exchanges the key for a token, then reuses it', async () => {
    const { fetchJson, calls } = mockFetchJson([
      { match: '/v3/auth', body: { token: 'temporary-token', expires: Date.now() + 1000 } },
      {
        match: '/v3/search/icons/priority',
        body: {
          data: [
            {
              id: 77,
              description: 'heart anatomy',
              tags: 'heart,anatomy,organ',
              team_name: 'Test Team',
              pack_name: 'Medical',
              images: {
                16: 'https://cdn-icons-png.flaticon.com/16/77.png',
                512: 'https://cdn-icons-png.flaticon.com/512/77.png',
              },
            },
          ],
        },
      },
    ]);

    const first = await searchFlaticon({ query: 'heart', limit: 4, apiKey: 'fl-key', fetchJson });
    await searchFlaticon({ query: 'heart', limit: 4, apiKey: 'fl-key', fetchJson });

    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({
      provider: 'flaticon',
      id: '77',
      format: 'png',
      url: 'https://cdn-icons-png.flaticon.com/512/77.png',
      author: 'Test Team',
    });
    expect(first[0]?.license.name).toContain('attribution required');

    // One auth call, two searches.
    expect(calls.filter((call) => call.url.includes('/v3/auth'))).toHaveLength(1);
    expect(
      calls.filter((call) => call.url.includes('/v3/search/icons')),
    ).toHaveLength(2);
    expect((calls[1]?.init?.headers as Record<string, string>).Authorization).toBe(
      'Bearer temporary-token',
    );
  });

  it('returns nothing when the token exchange fails', async () => {
    const { fetchJson, calls } = mockFetchJson([{ match: '/v3/auth', body: { token: '' } }]);
    expect(await searchFlaticon({ query: 'heart', limit: 4, apiKey: 'bad', fetchJson })).toEqual([]);
    expect(calls).toHaveLength(1);
    expect(flaticonProvider.requiresCredentials).toBe(true);
  });
});
