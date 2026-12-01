import type { AssetLicense } from '../../asset.discovery.js';
import type {
  AssetProviderAdapter,
  ProviderCandidate,
  ProviderFetchJson,
  ProviderSearchOptions,
} from './base.js';
import { hasCredential, isHttpsHost, queryParam, tagsFrom } from './base.js';

/**
 * Unsplash — official REST API (https://unsplash.com/documentation).
 *
 * Authentication is `Authorization: Client-ID <access key>`. Demo apps are
 * limited to 50 requests/hour, which the engine's search cache absorbs.
 *
 * Unsplash's API guidelines require two things this adapter keeps: credit the
 * photographer with a link back to the photo, and ping the photo's
 * `download_location` when a download is made. The latter is done by the
 * central downloader, best-effort, and never blocks the asset.
 */

const UNSPLASH_LICENSE: AssetLicense = {
  name: 'Unsplash License',
  url: 'https://unsplash.com/license',
  attribution: 'Unsplash',
};

export interface UnsplashPhoto {
  id?: string;
  width?: number;
  height?: number;
  alt_description?: string;
  description?: string;
  urls?: Record<string, string>;
  links?: { html?: string; download_location?: string };
  user?: { name?: string; links?: { html?: string } };
  tags?: Array<{ title?: string }>;
}

export interface UnsplashResponse {
  results?: UnsplashPhoto[];
}

export function unsplashSearchUrl(query: string, limit: number): string {
  const perPage = Math.min(30, Math.max(1, limit));
  return (
    `https://api.unsplash.com/search/photos?query=${queryParam(query)}` +
    `&per_page=${perPage}&orientation=landscape&content_filter=high`
  );
}

export function unsplashCandidates(
  photos: UnsplashPhoto[] | undefined,
  limit: number,
): ProviderCandidate[] {
  const candidates: ProviderCandidate[] = [];
  for (const photo of photos ?? []) {
    if (candidates.length >= limit) break;
    const url = photo.urls?.['regular'] ?? photo.urls?.['full'] ?? photo.urls?.['small'];
    // Unsplash image URLs carry query params instead of a file extension.
    if (!photo.id || !url || !isHttpsHost(url, 'images.unsplash.com')) continue;

    const name =
      (photo.alt_description ?? '').trim() ||
      (photo.description ?? '').trim() ||
      `Unsplash photo ${photo.id}`;

    candidates.push({
      provider: 'unsplash',
      id: photo.id,
      name,
      tags: tagsFrom(
        photo.alt_description,
        photo.description,
        ...(photo.tags ?? []).map((tag) => tag.title),
        'photograph',
      ),
      format: 'jpg',
      url,
      license: {
        ...UNSPLASH_LICENSE,
        attribution: photo.user?.name
          ? `Photo by ${photo.user.name} on Unsplash`
          : UNSPLASH_LICENSE.attribution,
      },
      colorful: true,
      ...(photo.width ? { width: photo.width } : {}),
      ...(photo.height ? { height: photo.height } : {}),
      ...(photo.user?.name ? { author: photo.user.name } : {}),
      ...(photo.links?.html ? { sourceUrl: photo.links.html } : {}),
      ...(photo.links?.download_location
        ? { downloadLocation: photo.links.download_location }
        : {}),
      transparent: false,
    });
  }
  return candidates;
}

/**
 * Unsplash requires a request to the photo's `download_location` endpoint when
 * an app downloads it. Best-effort and silent: it must never fail a download.
 */
export async function trackUnsplashDownload(
  downloadLocation: string | undefined,
  accessKey: string,
  fetchJson: ProviderFetchJson,
): Promise<void> {
  if (!downloadLocation || !hasCredential(accessKey)) return;
  if (!/^https:\/\/api\.unsplash\.com\//i.test(downloadLocation)) return;
  await fetchJson<unknown>(downloadLocation, {
    headers: { Authorization: `Client-ID ${accessKey.trim()}` },
  });
}

export async function searchUnsplash(options: ProviderSearchOptions): Promise<ProviderCandidate[]> {
  if (!hasCredential(options.apiKey)) return [];

  const data = await options.fetchJson<UnsplashResponse>(
    unsplashSearchUrl(options.query, options.limit),
    {
      headers: {
        Authorization: `Client-ID ${options.apiKey.trim()}`,
        'Accept-Version': 'v1',
      },
    },
  );
  return unsplashCandidates(data?.results, options.limit);
}

export const unsplashProvider: AssetProviderAdapter = {
  id: 'unsplash',
  label: 'Unsplash',
  kind: 'photograph',
  requiresCredentials: true,
  credentialEnv: 'UNSPLASH_ACCESS_KEY',
  docsUrl: 'https://unsplash.com/documentation',
  isConfigured: (apiKey) => hasCredential(apiKey),
  search: searchUnsplash,
  getLicense: (candidate) => candidate.license,
};
