import type { AssetLicense } from '../../asset.discovery.js';
import type {
  AssetProviderAdapter,
  ProviderCandidate,
  ProviderFetchJson,
  ProviderSearchOptions,
} from './base.js';
import { hasCredential, isHttpsImageUrl, queryParam, tagsFrom } from './base.js';

/**
 * clipart.free — keyed search API (https://clipart.free/api/clipart/search).
 *
 * Results are CC0 clipart, mostly vector SVGs, which is exactly what a small
 * educational tile wants. The key rides in the `key` query parameter; a
 * keyless install skips the adapter entirely.
 */

const CLIPART_LICENSE: AssetLicense = {
  name: 'CC0 1.0 (Public Domain)',
  url: 'https://creativecommons.org/publicdomain/zero/1.0/',
  attribution: 'clipart.free',
};

interface ClipartResult {
  slug?: string;
  title?: string;
  category?: string;
  license?: string;
  tags?: string[];
  creator?: string;
  width?: number;
  height?: number;
  page_url?: string;
  svg_url?: string;
  png_urls?: Record<string, string>;
}

interface ClipartResponse {
  total?: number;
  page?: number;
  per_page?: number;
  results?: ClipartResult[];
}

export function clipartImageUrl(result: ClipartResult): string | null {
  if (result.svg_url && isHttpsImageUrl(result.svg_url, 'clipart.free')) return result.svg_url;
  const pngs = result.png_urls;
  if (pngs) {
    for (const size of ['2000', '800', '400']) {
      const url = pngs[size];
      if (url && isHttpsImageUrl(url, 'clipart.free')) return url;
    }
  }
  return null;
}

export function clipartCandidates(results: ClipartResult[] | undefined, limit: number): ProviderCandidate[] {
  const candidates: ProviderCandidate[] = [];
  for (const result of results ?? []) {
    if (candidates.length >= limit) break;
    const url = clipartImageUrl(result);
    if (!url) continue;

    const name = (result.title ?? '').trim() || result.slug || 'clipart.free clipart';
    const format: ProviderCandidate['format'] = url.toLowerCase().endsWith('.svg') ? 'svg' : 'png';
    candidates.push({
      provider: 'clipart',
      id: result.slug || name,
      name,
      tags: tagsFrom(name, ...(result.tags ?? []), 'clipart', result.category),
      format,
      url,
      license: {
        ...CLIPART_LICENSE,
        ...(result.creator ? { attribution: `${result.creator} via clipart.free` } : {}),
      },
      colorful: true,
      ...(result.width ? { width: result.width } : {}),
      ...(result.height ? { height: result.height } : {}),
      ...(result.creator ? { author: result.creator } : {}),
      ...(result.page_url ? { sourceUrl: result.page_url } : {}),
      transparent: format === 'svg',
    });
  }
  return candidates;
}

export async function searchClipart(options: ProviderSearchOptions): Promise<ProviderCandidate[]> {
  if (!hasCredential(options.apiKey)) return [];

  const limit = Math.max(1, Math.min(30, options.limit));
  const url =
    `https://clipart.free/api/clipart/search?q=${queryParam(options.query)}` +
    `&key=${encodeURIComponent(options.apiKey.trim())}&per_page=${limit}`;
  const data = await options.fetchJson<ClipartResponse>(url);
  return clipartCandidates(data?.results, options.limit);
}

export const clipartProvider: AssetProviderAdapter = {
  id: 'clipart',
  label: 'clipart.free',
  kind: 'illustration',
  requiresCredentials: true,
  credentialEnv: 'CLIPART_API_KEY',
  docsUrl: 'https://clipart.free/api',
  isConfigured: (apiKey) => hasCredential(apiKey),
  search: searchClipart,
  getLicense: (candidate) => candidate.license,
};