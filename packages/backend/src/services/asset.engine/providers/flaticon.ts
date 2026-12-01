import type { AssetLicense } from '../../asset.discovery.js';
import type {
  AssetProviderAdapter,
  ProviderCandidate,
  ProviderFetchJson,
  ProviderSearchOptions,
} from './base.js';
import { hasCredential, isHttpsImageUrl, queryParam, tagsFrom } from './base.js';

/**
 * Flaticon — documented API v3 (https://api.flaticon.com/v3/docs).
 *
 * A private API key is exchanged for a 24-hour bearer token, which the adapter
 * caches in memory. Free-plan licences require visible attribution, so every
 * item is reported as `Flaticon Free License (attribution required)` and the
 * author/pack are stored for the credits file.
 *
 * The API's icon PNG renditions are served from cdn-icons-png.flaticon.com,
 * which is the URL the API itself returns; nothing is scraped from the site.
 */

const FLATICON_LICENSE: AssetLicense = {
  name: 'Flaticon Free License (attribution required)',
  url: 'https://www.flaticon.com/legal',
  attribution: 'Flaticon',
};

const FLATICON_API = 'https://api.flaticon.com/v3';
const TOKEN_TTL_MS = 23 * 60 * 60 * 1000;

interface FlaticonTokenResponse {
  token?: string;
  expires?: number;
}

interface FlaticonIcon {
  id?: number;
  description?: string;
  tags?: string;
  team_name?: string;
  family_name?: string;
  pack_name?: string;
  images?: Record<string, string>;
}

interface FlaticonSearchResponse {
  data?: FlaticonIcon[];
}

/** Cached bearer token, shared by every search in this process. */
const tokenCache = new Map<string, { token: string; at: number }>();

/** The largest PNG rendition the API offers for an icon. */
export function flaticonImageUrl(images: Record<string, string> | undefined): string | null {
  if (!images) return null;
  const sizes = Object.keys(images)
    .map((key) => ({ key, size: Number(key) }))
    .filter((entry) => Number.isFinite(entry.size) && entry.size > 0)
    .sort((a, b) => b.size - a.size);
  for (const { key } of sizes) {
    const url = images[key];
    if (url && isHttpsImageUrl(url, 'flaticon.com')) return url;
  }
  return null;
}

export function flaticonCandidates(
  icons: FlaticonIcon[] | undefined,
  limit: number,
): ProviderCandidate[] {
  const candidates: ProviderCandidate[] = [];
  for (const icon of icons ?? []) {
    if (candidates.length >= limit) break;
    const url = flaticonImageUrl(icon.images);
    if (!icon.id || !url) continue;

    const name = (icon.description ?? '').trim() || `Flaticon icon ${icon.id}`;
    candidates.push({
      provider: 'flaticon',
      id: String(icon.id),
      name,
      tags: tagsFrom(icon.description, icon.tags, icon.family_name, icon.pack_name, 'icon'),
      format: 'png',
      url,
      license: {
        ...FLATICON_LICENSE,
        attribution: icon.team_name
          ? `Flaticon — ${icon.team_name}${icon.pack_name ? ` (${icon.pack_name})` : ''}`
          : FLATICON_LICENSE.attribution,
      },
      colorful: true,
      ...(icon.team_name ? { author: icon.team_name } : {}),
      sourceUrl: `https://www.flaticon.com/search?word=${queryParam(name)}`,
      // Flaticon PNG renditions are delivered on a transparent canvas.
      transparent: true,
    });
  }
  return candidates;
}

async function accessToken(apiKey: string, fetchJson: ProviderFetchJson): Promise<string | null> {
  const cached = tokenCache.get(apiKey);
  if (cached && Date.now() - cached.at < TOKEN_TTL_MS) return cached.token;

  const response = await fetchJson<FlaticonTokenResponse>(`${FLATICON_API}/auth`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ apikey: apiKey }),
  });
  const token = response?.token?.trim();
  if (!token) return null;
  tokenCache.set(apiKey, { token, at: Date.now() });
  return token;
}

export async function searchFlaticon(options: ProviderSearchOptions): Promise<ProviderCandidate[]> {
  if (!hasCredential(options.apiKey)) return [];

  const apiKey = options.apiKey.trim();
  const token = await accessToken(apiKey, options.fetchJson);
  if (!token) return [];

  const limit = Math.min(100, Math.max(10, options.limit));
  const data = await options.fetchJson<FlaticonSearchResponse>(
    `${FLATICON_API}/search/icons/priority?q=${queryParam(options.query)}&limit=${limit}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  return flaticonCandidates(data?.data, options.limit);
}

export const flaticonProvider: AssetProviderAdapter = {
  id: 'flaticon',
  label: 'Flaticon',
  kind: 'icon',
  requiresCredentials: true,
  credentialEnv: 'FLATICON_API_KEY',
  docsUrl: 'https://api.flaticon.com/v3/docs',
  isConfigured: (apiKey) => hasCredential(apiKey),
  search: searchFlaticon,
  getLicense: (candidate) => candidate.license,
};

/** Test hook: forget cached tokens. */
export function resetFlaticonTokenCache(): void {
  tokenCache.clear();
}
