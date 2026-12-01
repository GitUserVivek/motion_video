import type { AssetLicense } from '../../asset.discovery.js';
import type {
  AssetProviderAdapter,
  ProviderCandidate,
  ProviderSearchOptions,
} from './base.js';
import { hasCredential, isHttpsImageUrl, queryParam, tagsFrom } from './base.js';

/**
 * Pexels — official REST API (https://www.pexels.com/api/documentation).
 *
 * The key rides in the `Authorization` header (no Bearer prefix). The licence
 * permits free commercial use without attribution, but Pexels asks apps to
 * credit the photographer and link back to the photo page, so both are stored
 * and rendered in the video's attribution report.
 *
 * A keyless install simply skips this adapter: no key, no request.
 */

const PEXELS_LICENSE: AssetLicense = {
  name: 'Pexels License',
  url: 'https://www.pexels.com/license/',
  attribution: 'Pexels',
};

export interface PexelsPhoto {
  id?: number;
  width?: number;
  height?: number;
  url?: string;
  photographer?: string;
  photographer_url?: string;
  alt?: string;
  src?: Record<string, string>;
}

export interface PexelsResponse {
  photos?: PexelsPhoto[];
}

/** One API page as the engine knows it; exported for testing. */
export function pexelsSearchUrl(query: string, limit: number): string {
  const perPage = Math.min(80, Math.max(1, limit));
  return `https://api.pexels.com/v1/search?query=${queryParam(query)}&per_page=${perPage}&orientation=landscape`;
}

export function pexelsCandidates(photos: PexelsPhoto[] | undefined, limit: number): ProviderCandidate[] {
  const candidates: ProviderCandidate[] = [];
  for (const photo of photos ?? []) {
    if (candidates.length >= limit) break;
    const url = photo.src?.['large'] ?? photo.src?.['medium'] ?? photo.src?.['original'];
    if (!photo.id || !url || !isHttpsImageUrl(url, 'images.pexels.com')) continue;

    const name = (photo.alt ?? '').trim() || `Pexels photo ${photo.id}`;
    candidates.push({
      provider: 'pexels',
      id: String(photo.id),
      name,
      tags: tagsFrom(photo.alt, 'photograph', 'photo'),
      format: 'jpg',
      url,
      license: {
        ...PEXELS_LICENSE,
        attribution: photo.photographer
          ? `Photo by ${photo.photographer} on Pexels`
          : PEXELS_LICENSE.attribution,
      },
      colorful: true,
      ...(photo.width ? { width: photo.width } : {}),
      ...(photo.height ? { height: photo.height } : {}),
      ...(photo.photographer ? { author: photo.photographer } : {}),
      ...(photo.url ? { sourceUrl: photo.url } : {}),
      transparent: false,
    });
  }
  return candidates;
}

export async function searchPexels(options: ProviderSearchOptions): Promise<ProviderCandidate[]> {
  if (!hasCredential(options.apiKey)) return [];

  const data = await options.fetchJson<PexelsResponse>(
    pexelsSearchUrl(options.query, options.limit),
    { headers: { Authorization: options.apiKey.trim() } },
  );
  return pexelsCandidates(data?.photos, options.limit);
}

export const pexelsProvider: AssetProviderAdapter = {
  id: 'pexels',
  label: 'Pexels',
  kind: 'photograph',
  requiresCredentials: true,
  credentialEnv: 'PEXELS_API_KEY',
  docsUrl: 'https://www.pexels.com/api/documentation',
  isConfigured: (apiKey) => hasCredential(apiKey),
  search: searchPexels,
  getLicense: (candidate) => candidate.license,
};
