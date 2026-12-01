import type {
  AssetCandidate,
  AssetLicense,
  AssetProviderId,
} from '../../asset.discovery.js';

/**
 * Shared shape of every asset source adapter.
 *
 * Downloads are deliberately NOT a provider method: one central downloader
 * enforces the byte limit, SVG sanitisation, licence policy and path safety, so
 * a new adapter cannot accidentally bypass them. An adapter answers two
 * questions — "what does this source have for this query?" and "what licence
 * does this item carry?" — and the engine does the rest.
 */

/** A candidate exactly as a provider reports it; the engine adds the score. */
export type ProviderCandidate = Omit<AssetCandidate, 'score'>;

/** Injected HTTP helper, so provider tests never touch the network. */
export type ProviderFetchJson = <T>(url: string, init?: RequestInit) => Promise<T | null>;

export interface ProviderSearchOptions {
  query: string;
  limit: number;
  /** Provider credential; empty means the adapter returns no results. */
  apiKey: string;
  fetchJson: ProviderFetchJson;
  /** Preferred orientation for photographic sources. */
  orientation?: 'landscape' | 'portrait' | 'squarish';
}

/** What kind of picture a source returns, used by the style matcher. */
export type ProviderKind =
  | 'illustration'
  | 'icon'
  | 'photograph'
  | 'scientific'
  | 'animation';

export interface AssetProviderAdapter {
  readonly id: AssetProviderId;
  /** Human-readable source name for logs, credits and the UI. */
  readonly label: string;
  readonly kind: ProviderKind;
  readonly requiresCredentials: boolean;
  /** Environment variable that carries the credential, when one is needed. */
  readonly credentialEnv?: string;
  readonly docsUrl?: string;
  /** True when this adapter has everything it needs to run. */
  isConfigured(apiKey?: string): boolean;
  search(options: ProviderSearchOptions): Promise<ProviderCandidate[]>;
  /** The licence for one item; never a guess based on the host alone. */
  getLicense(candidate: ProviderCandidate): AssetLicense;
}

/** An https URL on the source's own CDN, regardless of file extension. */
export function isHttpsHost(url: string, hostSuffix: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname.toLowerCase().endsWith(hostSuffix);
  } catch {
    return false;
  }
}

/** Only https image URLs from the source's own CDN may be downloaded. */
export function isHttpsImageUrl(url: string, hostSuffix?: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return false;
    if (hostSuffix && !parsed.hostname.toLowerCase().endsWith(hostSuffix)) return false;
    return /\.(?:svg|png|jpe?g|webp|gif)(?:\?|$)/i.test(parsed.pathname + parsed.search);
  } catch {
    return false;
  }
}

/** Split a free-text description into matching tags. */
export function tagsFrom(...values: Array<string | undefined>): string[] {
  const tags = new Set<string>();
  for (const value of values) {
    if (!value) continue;
    for (const tag of value.toLowerCase().split(/[^a-z0-9]+/)) {
      if (tag.length > 2) tags.add(tag);
    }
  }
  return [...tags].slice(0, 24);
}

/** Percent-encode a provider search phrase. */
export function queryParam(query: string): string {
  return encodeURIComponent(query.trim().slice(0, 120));
}

/** An adapter that needs a credential reports itself unconfigured without one. */
export function hasCredential(apiKey: string | undefined): boolean {
  return typeof apiKey === 'string' && apiKey.trim().length > 0;
}
