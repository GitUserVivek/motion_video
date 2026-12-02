import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { SceneInstruction } from '@edumotion/shared';
import { config } from '../config.js';
import { logInfo, logStep, logSuccess, logWarn } from '../logger.js';
import { assessLicense, type AttributionRecord } from './asset.engine/licenses.js';
import { rankAssetCandidates, type RankingContext } from './asset.engine/ranker.js';
import { inspectImage } from './asset.engine/processor.js';
import type { ProviderCandidate, ProviderSearchOptions } from './asset.engine/providers/base.js';
import { searchPexels } from './asset.engine/providers/pexels.js';
import { searchUnsplash, trackUnsplashDownload } from './asset.engine/providers/unsplash.js';
import { searchFlaticon } from './asset.engine/providers/flaticon.js';
import { searchClipart } from './asset.engine/providers/clipart.js';

/**
 * Automatic artwork discovery.
 *
 * The renderer can only use images that are inlined as `data:` URLs (no network
 * at render time), so this service downloads a small number of topic-relevant
 * illustrations into `resources/auto/` before the storyboard is built. The
 * existing artwork matcher indexes that folder like any hand-placed file, which
 * means a downloaded file is reused for every future video without any extra
 * bookkeeping.
 *
 * Rules this module follows:
 *  - only sources with an open licence (Iconify, OpenMoji, Wikimedia Commons,
 *    Openverse, the Met's Open Access collection, Cleveland Museum of Art,
 *    NASA, PhyloPic). PhyloPic is public and keyless; the Biodiversity
 *    Heritage Library needs a free key (BHL_API_KEY) and stays off until one is
 *    configured. Freepik (paid key, licence restrictions), SVGRepo (no API) and
 *    the World Bank (data-only API, photos live on Flickr) are deliberately NOT
 *    scraped;
 *  - downloads are cached by content hash and search results are cached on disk
 *    for a week, so a repeated topic costs nothing;
 *  - SVGs are sanitised (no scripts, no event handlers, no external references)
 *    before they may reach the renderer;
 *  - every failure is contained: rendering continues with the built-in SVG
 *    glyphs instead of waiting on a provider.
 */

const USER_AGENT = 'Anupam Classes/1.0 (local educational video generator)';
const COLLECTION_LICENSE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Bump when cached search results gain fields, so old entries are ignored. */
const SEARCH_CACHE_VERSION = 'v8';
const OPENMOJI_VERSION = '15.1.0';
const OPENMOJI_INDEX_URL =
  `https://cdn.jsdelivr.net/npm/openmoji@${OPENMOJI_VERSION}/data/openmoji.json`;
const OPENMOJI_SVG_BASE = `https://cdn.jsdelivr.net/npm/openmoji@${OPENMOJI_VERSION}/color/svg`;
const MAX_JSON_BYTES = 8 * 1024 * 1024;
const MAX_FETCH_ATTEMPTS = 3;
/** Wikimedia blocks bursty clients; keep all its API and upload calls serial. */
const WIKIMEDIA_MIN_INTERVAL_MS = 1100;
/**
 * Wikimedia now throttles original-file URLs much more aggressively than real
 * thumbnails. Ask for a normal 640px render, and for files narrower than that
 * fall back to a 320px thumbnail instead of the original upload.
 */
const WIKIMEDIA_THUMBNAIL_WIDTH = 640;
const WIKIMEDIA_SMALL_THUMBNAIL_WIDTH = 320;
/** Stop hammering Wikimedia for two minutes after a 429. */
const WIKIMEDIA_COOLDOWN_MS = 2 * 60 * 1000;
/** Iconify and jsDelivr need a shorter pause after a 429. */
const PROVIDER_COOLDOWN_MS = 60 * 1000;
/** A Retry-After this short can be waited out inside the request. */
const MAX_INLINE_RETRY_MS = 5_000;
const MAX_RETRY_DELAY_MS = 15_000;

/**
 * Retry-After is either delta-seconds (`120`) or an HTTP date. A missing or
 * malformed value is unknown, not zero: retrying immediately makes a 429 worse.
 */
export function parseRetryAfterMs(header: string | null, now = Date.now()): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(header);
  if (Number.isNaN(date)) return null;
  return Math.max(0, date - now);
}

/** Exponential backoff with jitter; an explicit Retry-After always wins. */
export function retryDelayMs(
  attempt: number,
  retryAfterMs: number | null,
  random = Math.random,
): number {
  if (retryAfterMs !== null) return Math.min(MAX_RETRY_DELAY_MS, Math.max(250, retryAfterMs));
  const ceiling = Math.min(MAX_RETRY_DELAY_MS, 800 * 2 ** Math.max(0, attempt - 1));
  const jitter = 0.5 + Math.min(1, Math.max(0, random())) * 0.5;
  return Math.max(250, Math.round(ceiling * jitter));
}

export type AssetFormat = 'svg' | 'png' | 'jpg' | 'webp';
export type AssetProviderId =
  | 'iconify'
  | 'openmoji'
  | 'wikimedia'
  | 'openverse'
  | 'met'
  | 'cleveland'
  | 'nasa'
  | 'phylopic'
  | 'bhl'
  | 'pexels'
  | 'unsplash'
  | 'flaticon'
  | 'clipart';

export interface AssetLicense {
  name: string;
  url?: string;
  attribution?: string;
}

export interface AssetCandidate {
  provider: AssetProviderId;
  /** Provider-specific id, e.g. `mdi:leaf` or an OpenMoji hexcode. */
  id: string;
  name: string;
  tags: string[];
  format: AssetFormat;
  url: string;
  license: AssetLicense;
  /** True when the provider delivers inherently colourful artwork. */
  colorful?: boolean;
  /** Reported dimensions, when the API publishes them. */
  width?: number;
  height?: number;
  /** Creator credited by the source, for the attribution report. */
  author?: string;
  /** Page the asset came from (not the raw file URL). */
  sourceUrl?: string;
  /** Unsplash's required download-tracking endpoint. */
  downloadLocation?: string;
  /** Known alpha channel; undefined when the source does not say. */
  transparent?: boolean;
  score: number;
}

export interface AssetLicenseAssessment {
  commercialUse: 'allowed' | 'not_allowed' | 'unknown';
  modification: 'allowed' | 'not_allowed' | 'unknown';
  attributionRequired: boolean;
  reason: string;
}

export interface AssetManifestEntry {
  query: string;
  provider: AssetProviderId;
  id: string;
  /** Human-readable title, for the attribution report. */
  name?: string;
  relativePath: string;
  format: AssetFormat;
  bytes: number;
  sha256: string;
  license: AssetLicense;
  downloadedAt: string;
  /** Creator credited by the source. */
  author?: string;
  /** Page the asset was published on. */
  sourceUrl?: string;
  /** Measured from the downloaded bytes, not trusted from the API. */
  width?: number;
  height?: number;
  transparent?: boolean;
  licenseAssessment?: AssetLicenseAssessment;
  /** Untouched download, kept when sanitising/tinting changed the stored copy. */
  originalPath?: string;
  /** File name at the source, for the attribution report. */
  sourceFileName?: string;
}

/** Licence/provenance details shown next to an artwork candidate in the UI. */
export interface AssetDescription {
  provider: AssetProviderId;
  title: string;
  author?: string;
  licenseName: string;
  licenseUrl?: string;
  sourceUrl?: string;
  width?: number;
  height?: number;
  transparent?: boolean;
  downloadedAt: string;
  commercialUse: 'allowed' | 'not_allowed' | 'unknown';
  modification: 'allowed' | 'not_allowed' | 'unknown';
  attributionRequired: boolean;
  licenseReason: string;
}

export interface DiscoverySummary {
  enabled: boolean;
  queries: string[];
  downloaded: number;
  reused: number;
  skipped: number;
  errors: string[];
}

interface SearchCacheEntry {
  at: number;
  candidates: AssetCandidate[];
}

interface OpenMojiEntry {
  hexcode?: string;
  annotation?: string;
  tags?: string;
  openmoji_tags?: string;
}

interface WikimediaImageInfo {
  thumburl?: string;
  url?: string;
  mime?: string;
  width?: number;
  height?: number;
  extmetadata?: Record<string, { value?: string }>;
}

interface WikimediaResponse {
  query?: {
    pages?: Record<string, { title?: string; imageinfo?: WikimediaImageInfo[] }>;
  };
}

interface OpenverseImage {
  id?: string;
  title?: string;
  url?: string;
  creator?: string;
  license?: string;
  license_version?: string;
  license_url?: string;
  mature?: boolean;
  tags?: Array<{ name?: string }>;
  foreign_landing_url?: string;
}

interface OpenverseResponse {
  results?: OpenverseImage[];
}

interface MetSearchResponse {
  total?: number;
  objectIDs?: number[];
}

interface MetObject {
  objectID?: number;
  title?: string;
  isPublicDomain?: boolean;
  primaryImage?: string;
  primaryImageSmall?: string;
  objectName?: string;
  department?: string;
  culture?: string;
  period?: string;
  dynasty?: string;
  medium?: string;
  artistDisplayName?: string;
  tags?: Array<{ term?: string }>;
}

interface ClevelandArtwork {
  id?: number;
  title?: string;
  creation_date?: string;
  share_license_status?: string;
  creators?: Array<{ description?: string }>;
  images?: { web?: { url?: string } };
}

interface ClevelandResponse {
  data?: ClevelandArtwork[];
}

interface NasaSearchItem {
  href?: string;
  data?: Array<{
    title?: string;
    description?: string;
    nasa_id?: string;
    keywords?: string[];
    secondary_creator?: string;
  }>;
  links?: Array<{ href?: string }>;
}

interface NasaResponse {
  collection?: { items?: NasaSearchItem[] };
}

interface PhylopicLink {
  href?: string;
  title?: string;
}

/** Both list endpoints answer with the same page envelope. */
interface PhylopicList {
  build?: number;
  _embedded?: { items?: unknown[] };
}

export interface PhylopicNode {
  uuid?: string;
  names?: Array<{ text?: string; class?: string }>;
  _links?: {
    cladeImages?: PhylopicLink;
    images?: PhylopicLink;
  };
}

export interface PhylopicImage {
  uuid?: string;
  attribution?: string;
  _links?: {
    vectorFile?: PhylopicLink;
    thumbnailFiles?: PhylopicLink[];
    license?: PhylopicLink;
    specificNode?: PhylopicLink;
    generalNode?: PhylopicLink;
  };
}

interface BhlAuthor {
  Name?: string;
}

export interface BhlPage {
  PageID?: number;
  PageUrl?: string;
  ThumbnailUrl?: string;
  FullSizeImageUrl?: string;
  PageTypes?: Array<{ PageTypeName?: string }>;
}

export interface BhlItem {
  ItemID?: string | number;
  Title?: string;
  Authors?: BhlAuthor[];
  Date?: string;
  CopyrightStatus?: string;
  LicenseUrl?: string;
  ItemUrl?: string;
  Pages?: BhlPage[];
}

interface BhlSearchItem {
  ItemID?: string | number;
  Title?: string;
  Authors?: BhlAuthor[];
  Date?: string;
}

interface BhlResponse<T> {
  Status?: string;
  ErrorMessage?: string;
  Result?: T;
}

interface IconifyCollection {
  info?: {
    name?: string;
    author?: { name?: string; url?: string };
    license?: { title?: string; spdx?: string; url?: string };
  };
}

/** Per-icon-set licences. Unknown sets fall back to a link to the set page. */
const ICONIFY_LICENSES: Record<string, AssetLicense> = {
  mdi: { name: 'Apache-2.0', url: 'https://www.apache.org/licenses/LICENSE-2.0', attribution: 'Material Design Icons' },
  tabler: { name: 'MIT', url: 'https://opensource.org/licenses/MIT' },
  ph: { name: 'MIT', url: 'https://opensource.org/licenses/MIT', attribution: 'Phosphor Icons' },
  'simple-icons': { name: 'CC0-1.0', url: 'https://creativecommons.org/publicdomain/zero/1.0/' },
  logos: { name: 'CC0-1.0', url: 'https://creativecommons.org/publicdomain/zero/1.0/' },
  'fluent-emoji': { name: 'MIT', url: 'https://opensource.org/licenses/MIT', attribution: 'Microsoft Fluent Emoji' },
  'fluent-emoji-flat': { name: 'MIT', url: 'https://opensource.org/licenses/MIT', attribution: 'Microsoft Fluent Emoji' },
  'material-symbols': { name: 'Apache-2.0', url: 'https://www.apache.org/licenses/LICENSE-2.0' },
  twemoji: { name: 'CC-BY-4.0', url: 'https://creativecommons.org/licenses/by/4.0/', attribution: 'Twitter Twemoji' },
  noto: { name: 'CC-BY-4.0', url: 'https://creativecommons.org/licenses/by/4.0/', attribution: 'Google Noto Emoji' },
};

const OPENMOJI_LICENSE: AssetLicense = {
  name: 'CC BY-SA 4.0',
  url: 'https://creativecommons.org/licenses/by-sa/4.0/',
  attribution: 'OpenMoji (HfG Schwäbisch Gmünd)',
};

/** NASA media is public domain for educational use; a named creator is credited. */
const NASA_LICENSE: AssetLicense = {
  name: 'NASA public domain',
  url: 'https://www.nasa.gov/nasa-brand-center/images-and-media/',
  attribution: 'NASA',
};

/**
 * PhyloPic publishes free silhouettes of animals, plants and other life forms
 * under Creative Commons licences, through a public API that needs no key.
 * Its vector files are pure black, which disappears on the dark scene cards, so
 * downloads are tinted to a warm off-white when they are stored.
 */
const PHYLOPIC_API = 'https://api.phylopic.org';
const BHL_API = 'https://www.biodiversitylibrary.org/api3';
const PHYLOPIC_TINT = '#F4EBDD';
const PHYLOPIC_ATTRIBUTION = 'PhyloPic';

/** A PhyloPic silhouette: the file is a `vectorFile` SVG under a CC licence. */
export function phylopicLicense(href: string | undefined): AssetLicense {
  const url = (href ?? '').trim();
  const lower = url.toLowerCase();
  if (!url) return { name: 'See PhyloPic', url: 'https://www.phylopic.org/', attribution: PHYLOPIC_ATTRIBUTION };
  if (lower.includes('/publicdomain/mark/') || lower.includes('/zero/')) {
    return { name: 'Public domain', url, attribution: PHYLOPIC_ATTRIBUTION };
  }
  const shareAlike = lower.match(/\/by-sa\/([\d.]+)/);
  if (shareAlike) {
    return { name: `CC BY-SA ${shareAlike[1]}`, url, attribution: PHYLOPIC_ATTRIBUTION };
  }
  const attributionOnly = lower.match(/\/by\/([\d.]+)/);
  if (attributionOnly) {
    return { name: `CC BY ${attributionOnly[1]}`, url, attribution: PHYLOPIC_ATTRIBUTION };
  }
  return { name: 'See PhyloPic', url, attribution: PHYLOPIC_ATTRIBUTION };
}

/** The scientific name of a PhyloPic node, which is what its images describe. */
export function phylopicNodeName(node: PhylopicNode): string {
  const names = node.names ?? [];
  const scientific = names.find((entry) => entry.class === 'scientific')?.text;
  return (scientific ?? names[0]?.text ?? '').trim();
}

/**
 * Silhouettes of one node, as candidates for the normal ranking. The image's own
 * node title is used when it has one: a fox silhouette filed under Canidae is
 * still a fox, and the specific name is what the verifier reads.
 */
export function phylopicCandidateList(
  node: PhylopicNode,
  images: PhylopicImage[],
  query: string,
  limit = 4,
): AssetCandidate[] {
  const nodeName = phylopicNodeName(node) || 'PhyloPic silhouette';
  const candidates: AssetCandidate[] = [];

  for (const image of images) {
    const url = image._links?.vectorFile?.href;
    if (!url || !/^https:\/\/images\.phylopic\.org\//i.test(url)) continue;

    const specific = (image._links?.specificNode?.title ?? '').trim();
    const general = (image._links?.generalNode?.title ?? '').trim();
    const name = specific || general || nodeName;

    const base: Omit<AssetCandidate, 'score'> = {
      provider: 'phylopic',
      id: image.uuid ?? url,
      name,
      tags: [name, nodeName, specific, general, image.attribution ?? '', 'silhouette'].filter(Boolean),
      format: 'svg',
      colorful: false,
      url,
      license: phylopicLicense(image._links?.license?.href),
    };

    const score = scoreAssetCandidate(base, query);
    if (score > 0) candidates.push({ ...base, score });
    if (candidates.length >= limit) break;
  }

  return candidates;
}

/** PhyloPic silhouettes are black; keep them visible on the dark tiles. */
export function tintSilhouetteSvg(svg: string, color = PHYLOPIC_TINT): string {
  return svg
    .replace(/fill\s*=\s*"#000000"/gi, `fill="${color}"`)
    .replace(/fill\s*=\s*"#000"/gi, `fill="${color}"`)
    .replace(/fill\s*=\s*"black"/gi, `fill="${color}"`);
}

interface BhlItemMetadata extends BhlItem {
  Pages?: BhlPage[];
}

/** BHL scan pages that carry an illustration, which is what a tile can use. */
export function bhlIllustrationPages(item: BhlItem, limit = 3): BhlPage[] {
  const pages: BhlPage[] = [];
  for (const page of item.Pages ?? []) {
    const types = (page.PageTypes ?? []).map((type) => (type.PageTypeName ?? '').trim().toLowerCase());
    if (!types.includes('illustration')) continue;
    if (!/^https?:\/\//i.test(page.FullSizeImageUrl ?? '')) continue;
    pages.push(page);
    if (pages.length >= limit) break;
  }
  return pages;
}

/**
 * BHL only serves public-domain or openly-licensed items here. Everything else
 * is skipped: an in-copyright plate must never end up in a rendered video.
 */
export function bhlLicense(item: BhlItem): AssetLicense | null {
  const licenseUrl = (item.LicenseUrl ?? '').trim();
  if (/^https?:\/\//i.test(licenseUrl)) {
    return {
      name: 'Creative Commons (see BHL)',
      url: licenseUrl,
      attribution: 'Biodiversity Heritage Library',
    };
  }
  const status = (item.CopyrightStatus ?? '').toLowerCase();
  if (
    status.includes('public domain') ||
    status.includes('no known copyright') ||
    status.includes('not in copyright')
  ) {
    return {
      name: 'Public domain',
      url: 'https://creativecommons.org/publicdomain/mark/1.0/',
      attribution: 'Biodiversity Heritage Library',
    };
  }
  return null;
}

/**
 * NASA publishes four renditions of every image (`~thumb`, `~small`,
 * `~medium`, `~orig`). The original upload is often tens of megabytes — too slow
 * and over the download limit — so pick the smallest web-sized rendition and
 * rewrite any other form of the same path.
 */
export function nasaPreviewUrl(hrefs: string[]): string | null {
  const jpegs = hrefs.filter((href) => /^https?:/i.test(href) && /\.jpe?g$/i.test(href));
  const rendition = (tag: string): string | undefined =>
    jpegs.find((href) => new RegExp(`~${tag}\\.jpe?g$`, 'i').test(href));

  const preview = rendition('small') ?? rendition('medium') ?? rendition('thumb');
  if (preview) return preview;

  const original = rendition('orig');
  return original ? original.replace(/~orig\.jpe?g$/i, '~small.jpg') : null;
}

/** The museum's open-access programme publishes its images under CC0 only. */
const CLEVELAND_LICENSE: AssetLicense = {
  name: 'CC0 1.0',
  url: 'https://creativecommons.org/publicdomain/zero/1.0/',
  attribution: 'Cleveland Museum of Art',
};

/** True only for a URL that points at a generated thumbnail, not an original. */
function isWikimediaThumbnailUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.hostname.startsWith('thumb.') || parsed.pathname.includes('/thumb/');
  } catch {
    return false;
  }
}

/**
 * Pick a URL that is guaranteed to be a thumbnail.
 *
 * The Commons API returns the original file as `thumburl` when the requested
 * width is at least the source width (marked `thumbnail_unscaled`). Those
 * original URLs are the ones that now return HTTP 429, while thumbnails from
 * thumb.wikimedia.org work. For smaller files, Special:FilePath generates a
 * 320px thumbnail instead of handing back the original.
 */
export function selectWikimediaThumbnailUrl(
  title: string,
  info: { thumburl?: string; url?: string; width?: number },
): string | null {
  const direct = info.thumburl ?? info.url;
  if (direct && isWikimediaThumbnailUrl(direct)) return direct;

  // A file this small has no smaller thumbnail; reject it instead of fetching
  // an original URL that Wikimedia may rate-limit. Without a known width we
  // cannot guarantee the fallback is scaled either, so skip it.
  if (info.width === undefined || info.width <= WIKIMEDIA_SMALL_THUMBNAIL_WIDTH) {
    return null;
  }
  if (!/^File:/i.test(title)) return null;

  const name = title.replace(/^File:/i, '').trim().replace(/ /g, '_');
  if (!name) return null;
  return (
    'https://commons.wikimedia.org/wiki/Special:FilePath/' +
    `${encodeURIComponent(name)}?width=${WIKIMEDIA_SMALL_THUMBNAIL_WIDTH}`
  );
}

/**
 * Iconify contains both monochrome outline sets and full-colour illustration
 * sets. Prefer the colourful ones whenever the search returns any; a white
 * outline on a dark card reads as a placeholder, not an illustration.
 */
const COLORFUL_ICONIFY_PREFIXES = new Set([
  'flat-color-icons',
  'fluent-emoji',
  'fluent-emoji-flat',
  'fluent-emoji-high-contrast',
  'twemoji',
  'noto',
  'noto-v1',
  'openmoji',
  'emojione',
  'fxemoji',
  'streamline-emojis',
  'skill-icons',
  'logos',
]);

/** Warm, readable fallback for a monochrome Iconify set. */
const FALLBACK_ICON_COLOR = '%23FFB703';

/** A provider that only matched part of a multi-word query is not conclusive. */
const CONFIDENT_ASSET_SCORE = 0.9;

/**
 * How much a provider's artwork is trusted at equal relevance. Colour-first
 * sources win, a real photograph beats a white outline icon, and exact matches
 * still decide the ranking.
 */
const PROVIDER_WEIGHT: Record<AssetProviderId, number> = {
  openmoji: 1.08,
  nasa: 1.04,
  wikimedia: 1.02,
  openverse: 1.0,
  met: 0.99,
  cleveland: 1.0,
  phylopic: 1.03,
  bhl: 0.98,
  iconify: 0.95,
  // Keyed sources are searched only when configured. At equal relevance a real
  // photograph beats a white outline icon, but an exact vector still wins.
  pexels: 0.99,
  unsplash: 0.99,
  flaticon: 1.0,
  clipart: 1.0,
};

/**
 * Words that describe how a picture is used rather than what it shows. They are
 * stripped from a scene search before it reaches a provider: "3D cube
 * transforming into box animation" searches far worse than "cube box".
 */
const QUERY_MODIFIERS = new Set([
  '3d', '2d', 'animated', 'animation', 'moving', 'motion', 'morph', 'morphing',
  'transforming', 'transformation', 'transform', 'demonstrating', 'showing',
  'holding', 'display', 'displayed', 'process', 'steps', 'step', 'stage',
  'stages', 'diagram', 'illustration', 'illustrated', 'infographic', 'visual',
  'visuals', 'picture', 'pictures', 'photo', 'photos', 'image', 'images', 'clip',
  'style', 'styled', 'concept', 'conceptual', 'basic', 'simple',
  'detailed', 'educational', 'classroom', 'explainer', 'explanation', 'overview',
  'summary', 'comparison', 'compare', 'compared', 'versus', 'split', 'screen',
  'annotated', 'labelled', 'labeled', 'components', 'component', 'parts', 'part',
  'types', 'type', 'counts', 'count', 'sizes', 'size', 'examples', 'example',
  'numbers', 'number', 'teacher', 'student', 'students', 'child', 'children',
  'kid', 'kids', 'person', 'people', 'boy', 'girl', 'man', 'woman',
]);

/** Query words that describe grammar rather than a thing to draw. */
const GENERIC_QUERY_WORDS = new Set([
  'the', 'and', 'but', 'for', 'with', 'this', 'that', 'these', 'those', 'from',
  'have', 'has', 'had', 'been', 'being', 'were', 'was', 'are', 'will', 'would',
  'can', 'could', 'should', 'may', 'might', 'must', 'into', 'onto', 'over',
  'under', 'between', 'through', 'about', 'after', 'before', 'when', 'where',
  'which', 'while', 'what', 'how', 'why', 'who', 'your', 'their', 'them',
  'they', 'you', 'our', 'its', 'his', 'her', 'all', 'any', 'each', 'every',
  'some', 'such', 'very', 'more', 'most', 'much', 'many', 'also', 'just',
  'like', 'than', 'then', 'there', 'here', 'now', 'not', 'yes', 'lets', 'let',
  'turn', 'turns', 'turning', 'make', 'makes', 'making', 'made', 'use', 'uses',
  'used', 'using', 'get', 'gets', 'keep', 'keeps', 'need', 'needs', 'help',
  'helps', 'call', 'called', 'means', 'mean', 'work', 'works', 'working',
  'happen', 'happens', 'really', 'actually', 'simply', 'maybe', 'still',
  'every', 'because', 'so', 'if', 'or', 'as', 'at', 'by', 'in', 'of', 'on',
  'to', 'up', 'we', 'it', 'is', 'be', 'do', 'does', 'did', 'one', 'two',
]);

/**
 * Terms worth searching for even when they appear once, because they are the
 * nouns an educational video is about. Multi-word terms are matched as text.
 */
const CONCEPT_LEXICON: readonly string[] = [
  'photosynthesis', 'chlorophyll', 'glucose', 'oxygen', 'carbon dioxide',
  'stomata', 'mitochondria', 'cell membrane', 'nucleus', 'dna', 'gene', 'enzyme',
  'protein', 'neuron', 'synapse', 'hormone', 'vaccine', 'antibody', 'bacteria',
  'virus', 'immune system', 'heart', 'ventricle', 'artery', 'blood vessel',
  'lung', 'kidney', 'liver', 'skeleton', 'femur', 'rib cage', 'skull',
  'brain', 'cerebrum', 'spinal cord', 'digestive system', 'protein',
  'atom', 'molecule', 'electron', 'proton', 'neutron', 'ion', 'covalent bond',
  'periodic table', 'acid', 'base', 'ph scale', 'gravity', 'friction',
  'magnetism', 'electricity', 'circuit', 'voltage', 'current', 'transistor',
  'semiconductor', 'microchip', 'cpu', 'gpu', 'memory', 'ram', 'hard drive',
  'operating system', 'algorithm', 'data structure', 'database', 'server',
  'router', 'internet', 'protocol', 'encryption', 'machine learning',
  'neural network', 'training data', 'model', 'artificial intelligence',
  'robot', 'sensor', 'solar panel', 'turbine', 'battery', 'engine', 'telescope',
  'satellite', 'rocket', 'orbit', 'planet', 'solar system', 'galaxy', 'black hole',
  'fraction', 'decimal', 'percentage', 'equation', 'algebra', 'geometry',
  'triangle', 'circle', 'graph', 'statistics', 'probability', 'calculator',
  'map', 'compass', 'volcano', 'earthquake', 'ecosystem', 'food chain',
  'recycling', 'climate change', 'greenhouse gas', 'water cycle', 'erosion',
];

/**
 * Whole-word patterns for the lexicon. `includes()` matches inside unrelated
 * words — "pyramid" contains "ram" — which searched for computer memory while
 * the scene was about geometry.
 */
const CONCEPT_PATTERNS = new Map(
  CONCEPT_LEXICON.map((term) => [
    term,
    new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`),
  ]),
);

/** Opening words that make a search a sentence fragment, not a subject. */
const QUERY_FRAGMENT_LEAD = new Set([
  'touch', 'touching', 'becomes', 'become', 'becoming', 'imagine', 'counting', 'count',
  'learn', 'learning', 'tell', 'tells', 'showing', 'shows', 'think', 'thinks', 'thought',
  'know', 'knows', 'see', 'sees', 'look', 'looks', 'remember', 'notice', 'noticed',
  'point', 'points', 'gets', 'makes', 'making', 'takes', 'taking',
  'gives', 'giving', 'puts', 'putting', 'going', 'goes', 'starting', 'starts',
  'comes', 'coming', 'wonder', 'wondering',
]);

/**
 * A search has to name a thing. One substantial word is fine
 * ("photosynthesis", and short nouns such as "cube" or "box"); a phrase must be
 * short and must not open with a verb ("touch sides" and "becomes pyramid" only
 * return unrelated photos).
 */
export function isUsableQuery(query: string): boolean {
  const words = tokenizeText(query);
  const first = words[0] ?? '';
  if (!first || QUERY_FRAGMENT_LEAD.has(first)) return false;
  // A query made only of narration filler ("ever wondered", "count them") names
  // no picture; providers answer it with unrelated stock photos.
  if (words.every((word) => SEARCH_NOISE.has(word))) return false;
  if (words.length === 1) return first.length >= 3 && !SEARCH_NOISE.has(first);
  return words.length <= 4;
}

/**
 * Words the narration uses to talk about the subject rather than to name it.
 * They are stripped from searches so "it is built from simple parts" cannot
 * become a request for a photo of "built".
 */
const SEARCH_NOISE = new Set([
  'ever', 'wonder', 'wonders', 'wondered', 'wondering', 'build', 'builds',
  'built', 'make', 'makes', 'made', 'count', 'counts', 'counted', 'counting',
  'trace', 'traces', 'traced', 'tracing', 'together', 'recap', 'review',
  'remember', 'notice', 'look', 'looks', 'looking', 'understand', 'understands',
  'understanding', 'explain', 'explains', 'explained', 'describe', 'describes',
  'describing', 'step', 'steps', 'begin', 'begins', 'start', 'starts', 'started',
  'see', 'seen', 'show', 'shows', 'shown', 'call', 'called', 'example', 'imagine',
  'suppose', 'now', 'still', 'even', 'like', 'just', 'very', 'help', 'helps',
]);

/**
 * Reduce a scene's search phrase to the nouns a provider can actually match.
 *
 * Storyboard models write searches as descriptions ("teacher demonstrating
 * Rubik's cube", "animated numbers showing cube/box component counts"). Those
 * phrases are poor provider queries: every modifier is another word a result can
 * fail to match, so a four-word query mostly returns stock photos that share one
 * generic word. Keeping the content nouns is what makes "cube" find a cube icon
 * instead of "the corner of a…" museum painting.
 */
export function compactQuery(query: string): string {
  const withoutPossessive = query.replace(/['\u2019]s\b/gi, ' ');
  const words = withoutPossessive
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const content = words.filter((word) =>
    !QUERY_MODIFIERS.has(word) &&
    !GENERIC_QUERY_WORDS.has(word) &&
    !/^\d+$/.test(word),
  );
  const core = (content.length > 0 ? content : words.filter((word) => !/^\d+$/.test(word)))
    .slice(0, 2);
  return core.join(' ');
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** API keys ride in the query string; never write one to the log. */
export function redactUrl(url: string): string {
  return url.replace(/([?&](?:apikey|api_key|key)=)[^&]*/gi, '$1***');
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function stripHtml(value: string): string {
  return value
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z#0-9]+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokenizeText(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 2 && !GENERIC_QUERY_WORDS.has(word));
}

/** Stable, filename-safe form of a query: `How does the heart work?` → `how-does-the-heart-work`. */
export function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

/**
 * Remove everything from an SVG that can execute, phone home, or reference an
 * external resource at render time. Returns null when the file is not an SVG or
 * still looks unsafe afterwards.
 */
export function sanitizeSvg(svg: string): string | null {
  if (!/<svg[\s>]/i.test(svg)) return null;

  const cleaned = svg
    .replace(/<\?xml[\s\S]*?\?>/gi, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/\son[a-z]+\s*=\s*"[^"]*"/gi, '')
    .replace(/\son[a-z]+\s*=\s*'[^']*'/gi, '')
    .replace(/\son[a-z]+\s*=\s*[^\s>]+/gi, '')
    // Keep local references (`href="#grad"`, `data:` images), drop the rest.
    .replace(/(?:xlink:)?href\s*=\s*"(?!#|data:image\/)[^"]*"/gi, '')
    .replace(/(?:xlink:)?href\s*=\s*'(?!#|data:image\/)[^']*'/gi, '')
    .replace(/(?:xlink:)?href\s*=\s*(?!#|"|')[^\s>]+/gi, '');

  if (/<script|\son[a-z]+\s*=|javascript:/i.test(cleaned)) return null;
  return cleaned;
}

/**
 * Turn the script into a handful of artwork searches. Concepts from the lexicon
 * win; otherwise the most repeated meaningful words and two-word phrases are
 * used, so an arbitrary topic still produces sensible queries.
 */
export function buildAssetQueries(script: string, max = 5): string[] {
  const scores = new Map<string, number>();

  const bump = (term: string, weight: number): void => {
    const key = term.toLowerCase().replace(/\s+/g, ' ').trim();
    if (key.length < 3 || /^\d+$/.test(key) || GENERIC_QUERY_WORDS.has(key)) return;
    // A phrase that opens on the verb is half a sentence, not a subject:
    // "count pyramid" is not a picture anyone publishes.
    if (key.includes(' ') && QUERY_FRAGMENT_LEAD.has(key.split(' ')[0] ?? '')) return;
    scores.set(key, (scores.get(key) ?? 0) + weight);
  };

  const lowerScript = script.toLowerCase();

  for (const rawSentence of script.split(/[.!?;\n]+/)) {
    const words = tokenizeText(rawSentence);
    for (const word of words) bump(word, 1);

    for (let i = 0; i < words.length - 1; i++) {
      const first = words[i];
      const second = words[i + 1];
      if (first && second) bump(`${first} ${second}`, 1.4);
    }
  }

  for (const term of CONCEPT_LEXICON) {
    if (CONCEPT_PATTERNS.get(term)?.test(lowerScript)) bump(term, 3);
  }

  const ranked = [...scores.entries()]
    .map(([term, score]) => ({
      term,
      // Prefer phrases and specific (longer) words over short generic ones.
      score: score + (term.includes(' ') ? 0.6 : 0) + Math.min(term.length, 18) * 0.03,
    }))
    .sort((a, b) => b.score - a.score);

  const seen = new Set<string>();
  const queries: string[] = [];

  for (const { term } of ranked) {
    const slug = slugify(term);
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    queries.push(term);
    if (queries.length >= Math.max(1, max)) break;
  }

  return queries;
}

/**
 * Build searches for one scene from its own words.
 *
 * The model's `assetQueries` are best, but split scenes (and repairs) often have
 * only a caption. In that case derive searches from the visible caption/bubble
 * and visual brief so the scene still gets artwork about what it is saying,
 * rather than a generic topic icon.
 */
/**
 * Words that name a part of a figure rather than a thing to search on its own.
 * On its own, "faces" searches human faces and "edges" searches the edge of a
 * platform; combined with the video's subject ("cube faces") both find the
 * labelled diagram that was actually wanted.
 */
const PART_TERMS = new Set([
  'face', 'faces', 'edge', 'edges', 'vertex', 'vertices', 'corner', 'corners',
  'side', 'sides', 'angle', 'angles', 'surface', 'surfaces', 'base', 'bases',
]);

/** Geometric relationship terms that should generate multi-word searches. */
const GEO_RELATION_TERMS = new Set([
  'connect', 'connecting', 'meets', 'meeting', 'meet at', 'joins', 'joining',
  'forms', 'forming', 'comprises', 'comprising', 'consists', 'consisting',
  'count', 'counting', 'steps', 'step by', 'step-by-step',
  'together', 'separate', 'across', 'along',
]);

export function isPartTerm(term: string): boolean {
  return PART_TERMS.has(term.trim().toLowerCase());
}

/** Check if a term is a geometric relationship word that should trigger multi-word searches. */
function isGeoRelation(term: string): boolean {
  return GEO_RELATION_TERMS.has(term.trim().toLowerCase());
}

export function buildSceneAssetQueries(
  scene: SceneInstruction,
  max = 3,
  /** The video's own subject, e.g. "cube"; anchors part words like "faces". */
  anchor = '',
): string[] {
  const caption = (scene.children ?? [])
    .flatMap((child) => {
      const entries = child.props['entries'];
      if (Array.isArray(entries)) {
        return entries
          .map((entry) => (entry as { text?: unknown }).text)
          .filter((value): value is string => typeof value === 'string');
      }
      const text = child.props['text'];
      return typeof text === 'string' ? [text] : [];
    })
    .join(' ')
    .trim();

  const clean = (raw: string): string => {
    const trimmed = raw
      .split(/\s+/)
      .filter((word) => {
        const bare = word.toLowerCase().replace(/[^a-z0-9%]/g, '');
        return bare.length > 0 && !SEARCH_NOISE.has(bare);
      })
      .join(' ')
      .trim();
    if (!trimmed) return '';
    // A short search the model wrote on purpose ("solar panel", "number line")
    // is left alone; only a descriptive phrase needs its nouns extracted.
    if (trimmed.split(/\s+/).length <= 3) return trimmed;
    return compactQuery(trimmed) || trimmed;
  };

  const explicit = (scene.assetQueries ?? []).map(clean).filter(Boolean);
  const keyTerms = (scene.keyTerms ?? []).map(clean).filter(Boolean);
  const derived = buildAssetQueries(
    `${scene.visualBrief ?? ''} ${caption}`.trim(),
    Math.max(max, 4),
  );

  // The scene's key terms come first: they are the concrete nouns the narration
  // is about, and the same list the verifier judges candidates against. A part
  // word is anchored to the video's subject so the search names both the whole
  // and its part. The model's descriptive searches follow, then words salvaged
  // from the caption as a last resort — this ordering means a verbose query can
  // no longer consume the whole per-scene budget and lock out "cube"/"box".
  // Check for geometric relationship terms that should generate multi-word searches.
  const subject = anchor.trim().toLowerCase();
  const hasGeoRelation = [...keyTerms, ...explicit].some(isGeoRelation);
  const planned = [
    ...keyTerms.map((term) =>
      subject && isPartTerm(term) && !term.toLowerCase().includes(subject)
        ? `${subject} ${term}`
        : term,
    ),
    ...explicit,
  ];

  // If the scene describes geometric relationships (edges meeting at vertices,
  // steps of counting, etc.), ensure multi-word queries are generated.
  const geoQueries: string[] = [];
  if (hasGeoRelation) {
    // Extract relationship phrases from the caption
    const caption = (scene.children ?? [])
      .flatMap((child) => {
        const entries = child.props['entries'];
        if (Array.isArray(entries)) {
          return entries
            .map((entry) => (entry as { text?: unknown }).text)
            .filter((value): value is string => typeof value === 'string');
        }
        const text = child.props['text'];
        return typeof text === 'string' ? [text] : [];
      })
      .join(' ');
    const captionLower = caption.toLowerCase();
    // Look for geometric relationship patterns
    const relationPatterns = [/edge.*vertex/, /vertex.*edge/, /corner.*edge/, /edge.*corner/];
    for (const pattern of relationPatterns) {
      if (pattern.test(captionLower)) {
        const match = captionLower.match(pattern);
        if (match) {
          geoQueries.push(match[0]);
        }
      }
    }
    // Also add 'edges meeting' and 'vertices counting' as fallback geometric queries
    if (!geoQueries.includes('edges meeting') && captionLower.includes('edges') && captionLower.includes('vertex')) {
      geoQueries.push('edges meeting');
    }
    if (!geoQueries.includes('vertices counting') && captionLower.includes('vertices') && captionLower.includes('count')) {
      geoQueries.push('vertices counting');
    }
  }

  const queries: string[] = [];
  const seen = new Set<string>();
  for (const query of [...geoQueries, ...planned, ...derived]) {
    if (!isUsableQuery(query)) continue;
    const slug = slugify(query);
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    queries.push(query);
    if (queries.length >= Math.max(1, max)) break;
  }
  return queries;
}

function tokenVariants(token: string): string[] {
  if (token.endsWith('ies') && token.length > 4) return [token, `${token.slice(0, -3)}y`];
  if (token.endsWith('ing') && token.length > 5) {
    const stem = token.slice(0, -3);
    return [token, stem, `${stem}e`];
  }
  if (token.endsWith('ed') && token.length > 5) {
    const stem = token.slice(0, -2);
    return [token, stem, `${stem}e`];
  }
  if (token.endsWith('s') && !token.endsWith('ss') && token.length > 3) {
    return [token, token.slice(0, -1)];
  }
  return [token, `${token}s`];
}

function coversToken(candidateTokens: Set<string>, queryToken: string): boolean {
  return tokenVariants(queryToken).some((variant) => candidateTokens.has(variant));
}

function candidateTokens(candidate: Omit<AssetCandidate, 'score'>): Set<string> {
  return new Set([
    ...tokenizeText(candidate.name),
    ...candidate.tags.flatMap((tag) => tokenizeText(tag)),
  ]);
}

/**
 * A result is only usable when it actually names the query. Multi-word queries
 * need two real hits, not one generic word, so a random photo whose description
 * happens to contain "layered" cannot stand in for "layered processing".
 */
export function isConfidentCandidate(
  candidate: Omit<AssetCandidate, 'score'>,
  query: string,
): boolean {
  const queryTokens = new Set(tokenizeText(query));
  if (queryTokens.size === 0) return false;

  const tokens = candidateTokens(candidate);
  const matched = [...queryTokens].filter((token) => coversToken(tokens, token)).length;
  const required = queryTokens.size <= 2 ? queryTokens.size : 2;
  return matched >= required;
}

/** Higher is better: how much of the query the candidate actually covers. */
export function scoreAssetCandidate(
  candidate: Omit<AssetCandidate, 'score'>,
  query: string,
): number {
  const queryTokens = new Set(tokenizeText(query));
  if (queryTokens.size === 0) return 0;

  const tokens = candidateTokens(candidate);
  let matched = 0;
  for (const token of queryTokens) {
    if (coversToken(tokens, token)) matched++;
  }

  const providerWeight = PROVIDER_WEIGHT[candidate.provider] ?? 0.95;
  const exact = candidate.name.toLowerCase().trim() === query.toLowerCase().trim() ? 0.2 : 0;
  const colorBonus = candidate.colorful ? 0.08 : 0;

  return Number(
    Math.min(1.2, (Math.min(1, matched / queryTokens.size) * providerWeight) + exact + colorBonus)
      .toFixed(3),
  );
}

class AssetDiscoveryService {
  private searchCache: Record<string, SearchCacheEntry> | null = null;
  private manifest: AssetManifestEntry[] | null = null;
  private openMojiIndex: OpenMojiEntry[] | null = null;
  private collectionLicenses: Record<string, AssetLicense> | null = null;
  private lastWikimediaRequestAt = 0;
  private hostBlockedUntil = new Map<string, number>();
  /** Hosts that failed during the current search, so an empty result is not cached. */
  private failedHosts = new Set<string>();

  isEnabled(): boolean {
    return config.assets.discoveryEnabled && typeof fetch === 'function';
  }

  /**
   * Download artwork for the concepts in `script`. Never throws: the caller
   * treats this as best-effort enrichment.
   */
  async ensureAssetsForScript(script: string): Promise<DiscoverySummary> {
    const summary: DiscoverySummary = {
      enabled: this.isEnabled(),
      queries: [],
      downloaded: 0,
      reused: 0,
      skipped: 0,
      errors: [],
    };

    if (!summary.enabled) {
      logInfo('Assets', 'Automatic discovery disabled — using built-in artwork');
      return summary;
    }

    summary.queries = buildAssetQueries(script, config.assets.maxQueriesPerJob);
    if (summary.queries.length === 0) {
      logInfo('Assets', 'No topic-specific search terms found in the script');
      return summary;
    }

    const startedAt = Date.now();

    for (const query of summary.queries) {
      try {
        const candidates = await this.discover(query);
        if (candidates.length === 0) {
          summary.skipped++;
          continue;
        }

        const status = await this.persistFirst(candidates, query);
        if (status === 'downloaded') summary.downloaded++;
        else if (status === 'reused') summary.reused++;
        else summary.skipped++;
      } catch (err) {
        summary.errors.push(`${query}: ${message(err)}`);
      }
    }

    this.writeCredits();

    const assetSummary =
      `${summary.downloaded} downloaded, ${summary.reused} reused, ` +
      `${summary.skipped} skipped (${summary.queries.length} search term(s), ` +
      `${Date.now() - startedAt}ms)`;
    if (summary.errors.length > 0) logWarn('Assets', assetSummary);
    else logSuccess('Assets', assetSummary);
    for (const error of summary.errors) logWarn('Assets', error);

    return summary;
  }

  /**
   * Download artwork for a set of scene-level queries. The storyboard has
   * already named what each scene needs, so these queries are more specific than
   * the old whole-script keyword list.
   */
  async ensureAssetsForQueries(
    rawQueries: string[],
    max = config.assets.maxQueriesPerJob,
    /** Style/format/type preferences of the video being built. */
    rankContext: RankingContext = {},
    providers?: string[],
    perProviderLimit = 1,
    bypassCache = false,
    exhaustive = false,
  ): Promise<DiscoverySummary> {
    const summary: DiscoverySummary = {
      enabled: this.isEnabled(),
      queries: [],
      downloaded: 0,
      reused: 0,
      skipped: 0,
      errors: [],
    };
    if (!summary.enabled) return summary;

    summary.queries = [...new Set(rawQueries.map((query) => query.trim()).filter(Boolean))]
      .slice(0, Math.max(1, max));
    if (summary.queries.length === 0) return summary;

    for (const query of summary.queries) {
      try {
        const candidates = await this.discover(query, providers, bypassCache, exhaustive);
        if (candidates.length === 0) {
          summary.skipped++;
          continue;
        }

        // Rank against this video's style and requirements, not the raw search
        // order. Blocked licences are dropped here and logged, not downloaded.
        const ranked = rankAssetCandidates(candidates, { ...rankContext, query });
        const usable = ranked.filter((entry) => !entry.blocked).map((entry) => entry.candidate);
        for (const entry of ranked.filter((item) => item.blocked)) {
          logWarn(
            'Assets',
            `Skipped ${entry.candidate.provider} “${entry.candidate.name}”: ${entry.license.reason}`,
          );
        }
        if (usable.length === 0) {
          summary.skipped++;
          continue;
        }

        // When a per-provider limit > 1 is requested (e.g. the search box),
        // persist up to that many candidates from every selected provider so
        // the picker can offer a real choice instead of one file per query.
        let downloaded = 0;
        let reused = 0;
        let skipped = 0;
        if (perProviderLimit > 1) {
          const byProvider = new Map<string, typeof usable>();
          for (const candidate of usable) {
            const list = byProvider.get(candidate.provider) ?? [];
            list.push(candidate);
            byProvider.set(candidate.provider, list);
          }
          for (const [, list] of byProvider) {
            for (const candidate of list.slice(0, perProviderLimit)) {
              const status = await this.persist(candidate, query);
              if (status === 'downloaded') downloaded++;
              else if (status === 'reused') reused++;
              else skipped++;
            }
          }
        } else {
          const status = await this.persistFirst(usable, query);
          if (status === 'downloaded') downloaded++;
          else if (status === 'reused') reused++;
          else skipped++;
        }
        if (downloaded > 0) summary.downloaded++;
        else if (reused > 0) summary.reused++;
        else summary.skipped++;
      } catch (err) {
        summary.errors.push(`${query}: ${message(err)}`);
      }
    }

    this.writeCredits();
    const sceneSummary =
      `Scene queries: ${summary.downloaded} downloaded, ${summary.reused} reused, ` +
      `${summary.skipped} skipped`;
    if (summary.errors.length > 0) logWarn('Assets', sceneSummary);
    else logSuccess('Assets', sceneSummary);
    for (const error of summary.errors) logWarn('Assets', error);
    return summary;
  }

  /** Downloaded files recorded so far, including licence and query. */
  getManifest(): AssetManifestEntry[] {
    return [...this.loadManifest()];
  }

  /** Provenance and licence of one stored file, or null for a hand-placed one. */
  describeAsset(relativePath: string): AssetDescription | null {
    const wanted = relativePath.replace(/\\/g, '/').replace(/^\.?\/+/, '');
    const entry = this.loadManifest().find((item) => item.relativePath === wanted);
    if (!entry) return null;
    const assessment = assessLicense(entry.license, config.assets.licensePolicy);
    return {
      provider: entry.provider,
      title: entry.name ?? entry.id,
      ...(entry.author ? { author: entry.author } : {}),
      licenseName: entry.license.name,
      ...(entry.license.url ? { licenseUrl: entry.license.url } : {}),
      ...(entry.sourceUrl ? { sourceUrl: entry.sourceUrl } : {}),
      ...(entry.width ? { width: entry.width } : {}),
      ...(entry.height ? { height: entry.height } : {}),
      ...(entry.transparent !== undefined ? { transparent: entry.transparent } : {}),
      downloadedAt: entry.downloadedAt,
      commercialUse: entry.licenseAssessment?.commercialUse ?? assessment.commercialUse,
      modification: entry.licenseAssessment?.modification ?? assessment.modification,
      attributionRequired:
        entry.licenseAssessment?.attributionRequired ?? assessment.attributionRequired,
      licenseReason: entry.licenseAssessment?.reason ?? assessment.reason,
    };
  }

  /**
   * Provenance records for the files one job actually used. Everything a licence
   * report must carry is assembled here: title, source, creator, licence, terms
   * and the untouched original file name.
   */
  getAttribution(relativePaths: string[]): AttributionRecord[] {
    const manifest = new Map(this.loadManifest().map((entry) => [entry.relativePath, entry]));
    const records: AttributionRecord[] = [];
    for (const relativePath of new Set(relativePaths)) {
      const entry = manifest.get(relativePath.replace(/\\/g, '/').replace(/^\.?\/+/, ''));
      if (!entry) continue;
      const assessment = assessLicense(entry.license, config.assets.licensePolicy);
      records.push({
        title: entry.name ?? entry.id,
        ...(entry.sourceUrl ? { sourceUrl: entry.sourceUrl } : {}),
        provider: entry.provider,
        ...(entry.author ? { creator: entry.author } : {}),
        licenseName: entry.license.name,
        ...(entry.license.url ? { licenseUrl: entry.license.url } : {}),
        ...(entry.license.attribution ? { attribution: entry.license.attribution } : {}),
        commercialUse: entry.licenseAssessment?.commercialUse ?? assessment.commercialUse,
        modification: entry.licenseAssessment?.modification ?? assessment.modification,
        attributionRequired:
          entry.licenseAssessment?.attributionRequired ?? assessment.attributionRequired,
        downloadedAt: entry.downloadedAt,
        originalFilename:
          entry.sourceFileName ?? entry.originalPath?.split('/').pop() ?? entry.relativePath.split('/').pop() ?? entry.id,
        localPath: entry.relativePath,
        licenseReason: entry.licenseAssessment?.reason ?? assessment.reason,
      });
    }
    return records;
  }

  /**
   * Colour-first providers are tried in order. Stop as soon as one has a fully
   * covered query; otherwise keep the partial results and try the next provider
   * so a generic colour emoji cannot beat a precise illustration.
   */
  private async discover(
    query: string,
    providers?: string[],
    bypassCache = false,
    exhaustive = false,
  ): Promise<AssetCandidate[]> {
    const providerList = providers && providers.length > 0 ? providers : config.assets.providers;
    if (!bypassCache) {
      const cached = this.readSearchCache(query);
      if (cached) {
        logInfo('Assets', `Search "${query}": ${cached.length} cached candidate(s)`);
        return cached;
      }
    }

    this.failedHosts.clear();
    logStep('Assets', `Searching "${query}"`, '🔎');
    const collected: AssetCandidate[] = [];

    for (const provider of providerList) {
      let candidates: AssetCandidate[] = [];

      if (provider === 'iconify') candidates = await this.searchIconify(query);
      else if (provider === 'openmoji') candidates = await this.searchOpenMoji(query);
      else if (provider === 'wikimedia') candidates = await this.searchWikimedia(query);
      else if (provider === 'openverse') candidates = await this.searchOpenverse(query);
      else if (provider === 'met') candidates = await this.searchMet(query);
      else if (provider === 'cleveland') candidates = await this.searchCleveland(query);
      else if (provider === 'nasa') candidates = await this.searchNasa(query);
      else if (provider === 'phylopic') candidates = await this.searchPhyloPic(query);
      else if (provider === 'bhl') candidates = await this.searchBhl(query);
      else if (provider === 'pexels') {
        candidates = await this.searchKeyed('pexels', query, config.assets.pexelsApiKey, searchPexels);
      } else if (provider === 'unsplash') {
        candidates = await this.searchKeyed('unsplash', query, config.assets.unsplashAccessKey, searchUnsplash);
      } else if (provider === 'flaticon') {
        candidates = await this.searchKeyed('flaticon', query, config.assets.flaticonApiKey, searchFlaticon);
      } else if (provider === 'clipart') {
        candidates = await this.searchKeyed('clipart', query, config.assets.clipartApiKey, searchClipart);
      }

      const confident = candidates.filter((candidate) => isConfidentCandidate(candidate, query));
      if (confident.length === 0) continue;
      collected.push(...confident);

      const best = Math.max(...confident.map((candidate) => candidate.score));
      if (!exhaustive && best >= CONFIDENT_ASSET_SCORE) break;
    }

    if (collected.length === 0) {
      // A provider outage or 429 is not "this topic has no artwork". Prefer an
      // expired search result over overwriting the cache with an empty list.
      const stale = this.readSearchCache(query, true);
      if (stale) {
        logWarn('Assets', `Providers unavailable; using cached results for "${query}"`);
        return stale;
      }
      if (this.failedHosts.size === 0) this.writeSearchCache(query, []);
      logInfo('Assets', `Search "${query}": no confident match`);
      return [];
    }

    const ranked = [...collected].sort((a, b) => b.score - a.score);
    const byProvider = ranked.reduce<Record<string, number>>((acc, c) => {
      acc[c.provider] = (acc[c.provider] ?? 0) + 1;
      return acc;
    }, {});
    const providerSummary = Object.entries(byProvider)
      .map(([p, n]) => `${p}:${n}`)
      .join(', ');
    this.writeSearchCache(query, ranked);
    logSuccess('Assets', `Search "${query}": ${ranked.length} candidate(s) [${providerSummary}]`);
    return ranked;
  }

  // ---- providers -------------------------------------------------------

  /**
   * Run a keyed REST adapter. No key means no request at all, so an install
   * without Pexels/Unsplash/Flaticon credentials behaves exactly as before.
   */
  private async searchKeyed(
    providerId: AssetProviderId,
    query: string,
    apiKey: string,
    search: (options: ProviderSearchOptions) => Promise<ProviderCandidate[]>,
  ): Promise<AssetCandidate[]> {
    if (!apiKey.trim()) return [];

    const fetchJson = <T>(url: string, init?: RequestInit): Promise<T | null> =>
      this.fetchJson<T>(url, init);

    try {
      const candidates = await search({
        query,
        limit: 12,
        apiKey,
        fetchJson,
        orientation: 'landscape',
      });
      return candidates.map((candidate) => ({
        ...candidate,
        provider: providerId,
        score: scoreAssetCandidate(candidate, query),
      }));
    } catch (err) {
      logWarn('Assets', `${providerId} search failed: ${message(err)}`);
      return [];
    }
  }

  private async searchIconify(query: string): Promise<AssetCandidate[]> {
    const data = await this.fetchJson<{ icons?: unknown }>(
      `https://api.iconify.design/search?query=${encodeURIComponent(query)}&limit=24`,
    );
    if (!data || !Array.isArray(data.icons)) return [];

    const parsedIcons: Array<{ prefix: string; name: string }> = [];

    for (const icon of data.icons.slice(0, 20)) {
      if (typeof icon !== 'string') continue;
      const [prefix, name] = icon.split(':');
      if (!prefix || !name) continue;
      parsedIcons.push({ prefix, name });
    }
    if (parsedIcons.length === 0) return [];

    // Keep emoji/flat-colour sets when any are available; only fall back to the
    // monochrome outline sets when the query has no colourful result at all.
    const colorfulIcons = parsedIcons.filter((icon) => COLORFUL_ICONIFY_PREFIXES.has(icon.prefix));
    const chosenIcons = (colorfulIcons.length > 0 ? colorfulIcons : parsedIcons).slice(0, 8);

    // Iconify publishes each set's real licence; resolve unknown prefixes once
    // instead of writing "See icon set" into the credits file.
    const licenses = await this.loadCollectionLicenses([
      ...new Set(chosenIcons.map((icon) => icon.prefix)),
    ]);

    return chosenIcons.map(({ prefix, name }) => {
      const colorful = COLORFUL_ICONIFY_PREFIXES.has(prefix);
      const base: Omit<AssetCandidate, 'score'> = {
        provider: 'iconify',
        id: `${prefix}:${name}`,
        name: name.replace(/-/g, ' '),
        tags: [prefix, name.replace(/-/g, ' ')],
        format: 'svg',
        colorful,
        // Colour sets carry their own palette; monochrome sets get a warm tint
        // instead of the old white tint, which disappeared into the cards.
        url: `https://api.iconify.design/${prefix}/${name}.svg?height=360${
          colorful ? '' : `&color=${FALLBACK_ICON_COLOR}`
        }`,
        license: licenses[prefix] ?? ICONIFY_LICENSES[prefix] ?? {
          name: 'See icon set',
          url: `https://icon-sets.iconify.design/${prefix}/`,
          attribution: prefix,
        },
      };

      return { ...base, score: scoreAssetCandidate(base, query) };
    });
  }

  /** Real licence titles from Iconify's collection metadata, cached for a month. */
  private async loadCollectionLicenses(prefixes: string[]): Promise<Record<string, AssetLicense>> {
    const cache = this.loadLicenseCache();
    const missing = prefixes.filter((prefix) => !cache[prefix]);
    if (missing.length === 0) return cache;

    const resolved = await Promise.all(
      missing.map(async (prefix) => {
        const data = await this.fetchJson<IconifyCollection>(
          `https://api.iconify.design/collection?prefix=${encodeURIComponent(prefix)}`,
        );
        const info = data?.info;
        const license = info?.license;
        if (!license) return null;

        return {
          prefix,
          license: {
            name: license.spdx ?? license.title ?? 'See icon set',
            ...(license.url ? { url: license.url } : {}),
            ...(info?.author?.name ? { attribution: info.author.name } : {}),
          },
        };
      }),
    );

    let changed = false;
    for (const entry of resolved) {
      if (!entry) continue;
      cache[entry.prefix] = entry.license;
      changed = true;
    }

    if (changed) this.saveLicenseCache(cache);
    return cache;
  }

  private loadLicenseCache(): Record<string, AssetLicense> {
    if (this.collectionLicenses) return this.collectionLicenses;

    const cachePath = path.join(config.assets.cacheDir, 'iconify-collections.json');

    try {
      const stat = fs.statSync(cachePath);
      if (Date.now() - stat.mtimeMs < COLLECTION_LICENSE_TTL_MS) {
        const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf-8')) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          this.collectionLicenses = parsed as Record<string, AssetLicense>;
          return this.collectionLicenses;
        }
      }
    } catch {
      // No usable cache yet.
    }

    this.collectionLicenses = {};
    return this.collectionLicenses;
  }

  private saveLicenseCache(cache: Record<string, AssetLicense>): void {
    try {
      fs.mkdirSync(config.assets.cacheDir, { recursive: true });
      fs.writeFileSync(
        path.join(config.assets.cacheDir, 'iconify-collections.json'),
        JSON.stringify(cache, null, 2),
        'utf-8',
      );
    } catch {
      // Caching licences is an optimisation only.
    }
  }

  private async searchOpenMoji(query: string): Promise<AssetCandidate[]> {
    const index = await this.loadOpenMojiIndex();
    if (!index) return [];

    const queryTokens = new Set(tokenizeText(query));
    if (queryTokens.size === 0) return [];

    const scored = index
      .map((entry) => {
        const tags = [
          ...new Set(
            tokenizeText(
              `${entry.annotation ?? ''} ${entry.tags ?? ''} ${entry.openmoji_tags ?? ''}`,
            ),
          ),
        ];
        const tagSet = new Set(tags);
        const hits = [...queryTokens].filter((token) => coversToken(tagSet, token)).length;
        return { entry, tags, hits };
      })
      .filter((item) => item.hits > 0 && typeof item.entry.hexcode === 'string')
      .sort((a, b) => b.hits - a.hits)
      .slice(0, 3);

    return scored.map(({ entry, tags }) => {
      const base: Omit<AssetCandidate, 'score'> = {
        provider: 'openmoji' as const,
        id: entry.hexcode ?? '',
        name: entry.annotation ?? entry.hexcode ?? 'openmoji',
        tags,
        format: 'svg' as const,
        colorful: true,
        url: `${OPENMOJI_SVG_BASE}/${entry.hexcode ?? ''}.svg`,
        license: OPENMOJI_LICENSE,
      };
      return { ...base, score: scoreAssetCandidate(base, query) };
    });
  }

  private async searchWikimedia(query: string): Promise<AssetCandidate[]> {
    const params = new URLSearchParams({
      action: 'query',
      format: 'json',
      generator: 'search',
      gsrnamespace: '6',
      // Keep drawings/SVG diagrams as well as photos: a labelled diagram is
      // often the best match for an educational caption.
      gsrsearch: query,
      gsrlimit: '8',
      prop: 'imageinfo',
      iiprop: 'url|mime|size|extmetadata',
      iiurlwidth: String(WIKIMEDIA_THUMBNAIL_WIDTH),
    });

    const data = await this.fetchJson<WikimediaResponse>(
      `https://commons.wikimedia.org/w/api.php?${params.toString()}`,
    );
    const pages = data?.query?.pages;
    if (!pages) return [];

    const candidates: AssetCandidate[] = [];

    for (const page of Object.values(pages)) {
      const info = page.imageinfo?.[0];
      const mime = info?.mime ?? '';
      if (!info || !mime) continue;

      const title = stripHtml(page.title ?? query);
      const url = selectWikimediaThumbnailUrl(title, info);
      if (!url) continue;

      // An SVG thumbnail from Commons is a PNG render, so it is treated as a
      // raster image and does not need the SVG sanitiser.
      const format: AssetFormat | null = mime.includes('svg')
        ? 'png'
        : mime.includes('png')
          ? 'png'
          : mime.includes('jpeg') || mime.includes('jpg')
            ? 'jpg'
            : mime.includes('webp')
              ? 'webp'
              : null;
      if (!format) continue;

      const licenseName = stripHtml(info?.extmetadata?.['LicenseShortName']?.value ?? '');
      const licenseUrl = stripHtml(info?.extmetadata?.['LicenseUrl']?.value ?? '');
      const artist = stripHtml(info?.extmetadata?.['Artist']?.value ?? '');
      const description = stripHtml(
        info?.extmetadata?.['ImageDescription']?.value ?? '',
      ).slice(0, 500);

      const base: Omit<AssetCandidate, 'score'> = {
        provider: 'wikimedia',
        id: title,
        name: title.replace(/^File:/i, '').replace(/\.[^.]+$/, ''),
        tags: [title, description],
        format,
        colorful: true,
        url,
        license: {
          name: licenseName || 'See Wikimedia Commons',
          ...(licenseUrl ? { url: licenseUrl } : {}),
          ...(artist ? { attribution: artist } : {}),
        },
        ...(artist ? { author: artist } : {}),
        // The file page is the canonical attribution link on Commons.
        sourceUrl: `https://commons.wikimedia.org/wiki/${title.replace(/ /g, '_')}`,
      };

      candidates.push({ ...base, score: scoreAssetCandidate(base, query) });
    }

    return candidates;
  }

  /**
   * Openverse aggregates CC-licensed images from Flickr, museums and archives,
   * which is the broadest keyless pool outside Wikimedia. Its anonymous search
   * endpoint answers in well under the asset timeout, unlike the older
   * 15–24s responses that made it lose every race.
   *
   * Results are photos of the subject rather than icons, so they rank beside
   * Wikimedia and are verified by the asset judge like any other candidate.
   */
  private async searchOpenverse(query: string): Promise<AssetCandidate[]> {
    const params = new URLSearchParams({
      q: query,
      page_size: '12',
      mature: 'false',
      license: 'cc0,by,by-sa',
    });
    const data = await this.fetchJson<OpenverseResponse>(
      `https://api.openverse.org/v1/images/?${params.toString()}`,
    );
    const results = Array.isArray(data?.results) ? data.results : [];
    const candidates: AssetCandidate[] = [];

    for (const image of results.slice(0, 10)) {
      // Openverse carries a mature flag; adult artwork must never reach a
      // classroom video, whatever the query matched.
      if (image.mature) continue;

      const url = typeof image.url === 'string' ? image.url : '';
      if (!/^https?:/i.test(url)) continue;

      const format: AssetFormat | null = /\.png(\?|$)/i.test(url)
        ? 'png'
        : /\.jpe?g(\?|$)/i.test(url)
          ? 'jpg'
          : /\.webp(\?|$)/i.test(url)
            ? 'webp'
            : null;
      if (!format) continue;

      const title = stripHtml(image.title ?? '').trim();
      const tags = (image.tags ?? [])
        .map((tag) => stripHtml(tag.name ?? ''))
        .filter(Boolean);
      const code = (image.license ?? '').trim().toLowerCase();
      const version = stripHtml(image.license_version ?? '').trim();
      const licenseName = code === 'cc0'
        ? 'CC0 1.0'
        : code === 'pdm'
          ? 'Public domain'
          : code
            ? `CC ${code.toUpperCase()}${version ? ` ${version}` : ''}`
            : 'See Openverse';
      const creator = stripHtml(image.creator ?? '').trim();

      const base: Omit<AssetCandidate, 'score'> = {
        provider: 'openverse',
        id: image.id ?? title,
        name: title || stripHtml(image.id ?? '').trim() || 'openverse image',
        tags: [title, ...tags],
        format,
        colorful: true,
        url,
        license: {
          name: licenseName,
          ...(image.license_url ? { url: image.license_url } : {}),
          ...(creator ? { attribution: creator } : {}),
        },
      };

      const score = scoreAssetCandidate(base, query);
      if (score > 0) candidates.push({ ...base, score });
    }

    return candidates;
  }

  /**
   * The Metropolitan Museum of Art's Open Access collection (CC0) opens with a
   * cheap id-only search; each candidate then costs one object lookup, which is
   * why only the first few ids are fetched.
   */
  private async searchMet(query: string): Promise<AssetCandidate[]> {
    const search = await this.fetchJson<MetSearchResponse>(
      'https://collectionapi.metmuseum.org/public/collection/v1.1/search' +
        `?q=${encodeURIComponent(query)}&hasImages=true&limit=8`,
    );
    const ids = (Array.isArray(search?.objectIDs) ? search.objectIDs : []).slice(0, 4);
    if (ids.length === 0) return [];

    const objects = await Promise.all(
      ids.map((id) =>
        this.fetchJson<MetObject>(
          `https://collectionapi.metmuseum.org/public/collection/v1/objects/${encodeURIComponent(String(id))}`,
        ),
      ),
    );

    const candidates: AssetCandidate[] = [];
    for (const object of objects) {
      if (!object || object.isPublicDomain !== true) continue;

      const title = stripHtml(object.title ?? '').trim();
      const url = object.primaryImageSmall || object.primaryImage || '';
      if (!title || !/^https?:/i.test(url)) continue;

      const format: AssetFormat | null = /\.png(\?|$)/i.test(url)
        ? 'png'
        : /\.jpe?g(\?|$)/i.test(url)
          ? 'jpg'
          : null;
      if (!format) continue;

      const artist = stripHtml(object.artistDisplayName ?? '').trim();
      const tags = [
        stripHtml(object.objectName ?? ''),
        stripHtml(object.department ?? ''),
        stripHtml(object.culture ?? ''),
        stripHtml(object.period ?? ''),
        stripHtml(object.dynasty ?? ''),
        stripHtml(object.medium ?? ''),
        artist,
        ...(object.tags ?? []).map((tag) => stripHtml(tag.term ?? '')),
      ].filter(Boolean);

      const base: Omit<AssetCandidate, 'score'> = {
        provider: 'met',
        id: String(object.objectID ?? title),
        name: title,
        tags: [title, ...tags],
        format,
        colorful: true,
        url,
        license: {
          name: 'CC0 1.0',
          url: 'https://creativecommons.org/publicdomain/zero/1.0/',
          attribution: artist || 'The Metropolitan Museum of Art',
        },
      };

      const score = scoreAssetCandidate(base, query);
      if (score > 0) candidates.push({ ...base, score });
    }

    return candidates;
  }

  /**
   * The Cleveland Museum of Art publishes high-resolution images of its
   * collection as CC0, with a searchable title and date. It is the only source
   * here that returns real artwork for a humanities or history scene.
   *
   * Its search API answers in under two seconds, unlike the Openverse API which
   * took 15–24s per query on every cold search and so always lost to the asset
   * timeout.
   */
  private async searchCleveland(query: string): Promise<AssetCandidate[]> {
    const data = await this.fetchJson<ClevelandResponse>(
      'https://openaccess-api.clevelandart.org/api/artworks/' +
        `?q=${encodeURIComponent(query)}&has_image=1&limit=12`,
    );
    const artworks = Array.isArray(data?.data) ? data.data : [];
    const candidates: AssetCandidate[] = [];

    for (const artwork of artworks.slice(0, 10)) {
      // Anything outside the open-access programme cannot be shown.
      if (artwork.share_license_status !== 'CC0') continue;

      const title = stripHtml(artwork.title ?? '').trim();
      const url = artwork.images?.web?.url;
      if (!title || typeof url !== 'string' || !/^https?:/i.test(url)) continue;

      const format: AssetFormat | null = /\.png$/i.test(url)
        ? 'png'
        : /\.jpe?g$/i.test(url)
          ? 'jpg'
          : null;
      if (!format) continue;

      const dated = stripHtml(artwork.creation_date ?? '').trim();
      const creators = (artwork.creators ?? [])
        .map((creator) => stripHtml(creator.description ?? ''))
        .filter(Boolean);

      const base: Omit<AssetCandidate, 'score'> = {
        provider: 'cleveland',
        id: String(artwork.id ?? title),
        name: title,
        tags: [title, dated, ...creators],
        format,
        colorful: true,
        url,
        license: {
          ...CLEVELAND_LICENSE,
          ...(creators[0] ? { attribution: creators[0] } : {}),
        },
      };

      const score = scoreAssetCandidate(base, query);
      if (score > 0) candidates.push({ ...base, score });
    }

    return candidates;
  }

  /**
   * NASA's image library is public domain and describes its own subjects, which
   * makes it the best source for space, Earth-science and spacecraft scenes.
   */
  private async searchNasa(query: string): Promise<AssetCandidate[]> {
    const data = await this.fetchJson<NasaResponse>(
      'https://images-api.nasa.gov/search' +
        `?q=${encodeURIComponent(query)}&media_type=image&page_size=12`,
    );
    const items = data?.collection?.items ?? [];
    const candidates: AssetCandidate[] = [];

    for (const item of items.slice(0, 10)) {
      const info = item.data?.[0];
      const title = stripHtml(info?.title ?? '').trim();
      const url = nasaPreviewUrl(
        (Array.isArray(item.links) ? item.links : [])
          .map((link) => link.href ?? '')
          .filter(Boolean),
      );
      if (!title || !url) continue;

      const description = stripHtml(info?.description ?? '').slice(0, 500);
      const keywords = (info?.keywords ?? []).map((keyword) => stripHtml(keyword)).filter(Boolean);
      const creator = stripHtml(info?.secondary_creator ?? '').trim();

      const base: Omit<AssetCandidate, 'score'> = {
        provider: 'nasa',
        id: info?.nasa_id ?? title,
        name: title,
        tags: [title, description, ...keywords],
        format: 'jpg',
        colorful: true,
        url,
        license: { ...NASA_LICENSE, ...(creator ? { attribution: creator } : {}) },
      };

      const score = scoreAssetCandidate(base, query);
      if (score > 0) candidates.push({ ...base, score });
    }

    return candidates;
  }

  /**
   * PhyloPic holds free silhouettes of species, indexed by taxonomic name. The
   * name list also tells us which build to page through, so an old cached build
   * can never be requested. Only the first two matching nodes are expanded: each
   * one costs another request and a tile needs a single picture.
   */
  private async searchPhyloPic(query: string): Promise<AssetCandidate[]> {
    const name = compactQuery(query) || query.trim().toLowerCase();
    if (!name || !isUsableQuery(name)) return [];

    const meta = await this.fetchJson<PhylopicList>(
      `${PHYLOPIC_API}/nodes?filter_name=${encodeURIComponent(name)}`,
    );
    const build = typeof meta?.build === 'number' ? meta.build : null;
    if (!build) return [];

    const nodePage = await this.fetchJson<PhylopicList>(
      `${PHYLOPIC_API}/nodes?build=${build}&embed_items=true` +
        `&filter_name=${encodeURIComponent(name)}&page=0`,
    );
    const nodes = Array.isArray(nodePage?._embedded?.items)
      ? (nodePage._embedded.items as PhylopicNode[])
      : [];

    const candidates: AssetCandidate[] = [];
    for (const node of nodes.slice(0, 2)) {
      const href = node._links?.cladeImages?.href ?? node._links?.images?.href;
      if (!href) continue;

      // The link already carries the build; only the page and the embedded
      // items have to be added.
      const separator = href.includes('?') ? '&' : '?';
      const imagePage = await this.fetchJson<PhylopicList>(
        `${PHYLOPIC_API}${href}${separator}embed_items=true&page=0`,
      );
      const images = Array.isArray(imagePage?._embedded?.items)
        ? (imagePage._embedded.items as PhylopicImage[])
        : [];
      candidates.push(...phylopicCandidateList(node, images, query));
    }

    return candidates;
  }

  /**
   * The Biodiversity Heritage Library has no keyless API and its image search
   * works at item level, so this provider only runs when a free API key is
   * configured. It looks for plates (pages BHL itself tags as illustrations) of
   * public-domain or openly-licensed items — never an in-copyright scan.
   */
  private async searchBhl(query: string): Promise<AssetCandidate[]> {
    const key = config.assets.bhlApiKey;
    if (!key || !isUsableQuery(query)) return [];

    const bhlUrl = (params: Record<string, string>): string =>
      `${BHL_API}?${new URLSearchParams({ ...params, format: 'json', apikey: key }).toString()}`;

    const search = await this.fetchJson<BhlResponse<BhlSearchItem[]>>(
      bhlUrl({
        op: 'PublicationSearch',
        searchterm: query,
        searchtype: 'F',
        pageSize: '5',
      }),
    );
    const items = Array.isArray(search?.Result) ? search.Result : [];

    const candidates: AssetCandidate[] = [];
    for (const item of items.slice(0, 3)) {
      if (item.ItemID === undefined || item.ItemID === null) continue;

      const metadata = await this.fetchJson<BhlResponse<BhlItemMetadata[]>>(
        bhlUrl({ op: 'GetItemMetadata', id: String(item.ItemID), pages: 't' }),
      );
      const detail = Array.isArray(metadata?.Result) ? metadata.Result[0] : undefined;
      if (!detail) continue;

      const license = bhlLicense(detail);
      if (!license) continue;

      const title = stripHtml(detail.Title ?? item.Title ?? '').trim();
      if (!title) continue;

      const authors = (detail.Authors ?? [])
        .map((author) => stripHtml(author.Name ?? ''))
        .filter(Boolean)
        .slice(0, 2);
      const dated = stripHtml(detail.Date ?? item.Date ?? '').trim();

      for (const page of bhlIllustrationPages(detail)) {
        const url = page.FullSizeImageUrl ?? '';
        if (!url) continue;

        const base: Omit<AssetCandidate, 'score'> = {
          provider: 'bhl',
          id: String(page.PageID ?? `${item.ItemID}`),
          name: title,
          tags: [title, ...authors, dated, 'illustration', 'plate'],
          format: 'jpg',
          colorful: true,
          url,
          license,
        };

        const score = scoreAssetCandidate(base, query);
        if (score > 0) candidates.push({ ...base, score });
      }
      if (candidates.length >= 4) break;
    }

    return candidates;
  }

  private async loadOpenMojiIndex(): Promise<OpenMojiEntry[] | null> {
    if (this.openMojiIndex) return this.openMojiIndex;

    const cachePath = path.join(config.assets.cacheDir, 'openmoji-index.json');

    try {
      const stat = fs.statSync(cachePath);
      if (Date.now() - stat.mtimeMs < config.assets.searchCacheTtlMs) {
        this.openMojiIndex = JSON.parse(fs.readFileSync(cachePath, 'utf-8')) as OpenMojiEntry[];
        return this.openMojiIndex;
      }
    } catch {
      // No usable cache yet.
    }

    const raw = await this.fetchBuffer(OPENMOJI_INDEX_URL, MAX_JSON_BYTES);
    if (!raw) return null;

    try {
      const parsed = JSON.parse(raw.toString('utf-8')) as unknown;
      if (!Array.isArray(parsed)) return null;
      this.openMojiIndex = parsed.filter(
        (entry): entry is OpenMojiEntry => typeof entry === 'object' && entry !== null,
      );
      fs.mkdirSync(config.assets.cacheDir, { recursive: true });
      fs.writeFileSync(cachePath, raw);
      return this.openMojiIndex;
    } catch (err) {
      logWarn('Assets', `OpenMoji index unreadable: ${message(err)}`);
      return null;
    }
  }

  // ---- download & storage ---------------------------------------------

  /** If the best URL is throttled or unsafe, try the next confident match. */
  private async persistFirst(
    candidates: AssetCandidate[],
    query: string,
  ): Promise<'downloaded' | 'reused' | 'skipped'> {
    // Try several matches: the top results may all come from a host that is
    // cooling down, while a later Iconify/OpenMoji candidate can still load.
    for (const candidate of candidates.slice(0, 6)) {
      const status = await this.persist(candidate, query);
      if (status !== 'skipped') return status;
    }
    return 'skipped';
  }

  private async persist(
    candidate: AssetCandidate,
    query: string,
  ): Promise<'downloaded' | 'reused' | 'skipped'> {
    // A previous job may already have this exact provider asset. Re-fetching it
    // just to hash the bytes wastes bandwidth and triggers Wikimedia's limiter.
    const alreadyStored = this.loadManifest().some(
      (entry) =>
        entry.provider === candidate.provider &&
        entry.id === candidate.id &&
        fs.existsSync(path.join(config.storage.resourcesDir, entry.relativePath)),
    );
    if (alreadyStored) return 'reused';

    // A licence we cannot justify is never downloaded. The default policy is
    // strict: unknown, non-commercial and no-derivatives licences are refused.
    const assessment = assessLicense(candidate.license, config.assets.licensePolicy);
    if (assessment.verdict === 'blocked') {
      logWarn(
        'Assets',
        `Licence blocked ${candidate.provider} “${candidate.name}”: ${assessment.reason}`,
      );
      return 'skipped';
    }

    const isSvg = candidate.format === 'svg';
    const limit = isSvg ? config.assets.maxSvgBytes : config.assets.maxRasterBytes;

    const raw = await this.fetchBuffer(candidate.url, limit);
    if (!raw) return 'skipped';

    let body = raw;
    if (isSvg) {
      const cleaned = sanitizeSvg(raw.toString('utf-8'));
      if (!cleaned) {
        logWarn('Assets', `Rejected unsafe SVG from ${candidate.provider}: ${candidate.id}`);
        return 'skipped';
      }
      body = Buffer.from(
        candidate.provider === 'phylopic' ? tintSilhouetteSvg(cleaned) : cleaned,
        'utf-8',
      );
    }

    // Sniff the bytes instead of trusting the provider's extension: a 404 HTML
    // page saved as `heart.png` must never reach the renderer.
    const inspection = inspectImage(body);
    if (!inspection || inspection.format === 'json') {
      logWarn('Assets', `Rejected non-image payload from ${candidate.provider}: ${candidate.url}`);
      return 'skipped';
    }
    if (isSvg !== (inspection.format === 'svg')) {
      logWarn(
        'Assets',
        `Rejected ${candidate.provider} ${candidate.id}: expected ${candidate.format}, got ${inspection.format}`,
      );
      return 'skipped';
    }
    if (inspection.problems.length > 0) {
      logWarn(
        'Assets',
        `Rejected ${candidate.provider} ${candidate.id}: ${inspection.problems[0]}`,
      );
      return 'skipped';
    }

    const detected = inspection.format === 'jpeg' ? 'jpg' : inspection.format;
    if (detected !== 'svg' && detected !== 'png' && detected !== 'jpg' && detected !== 'webp') {
      logWarn('Assets', `Unsupported image format from ${candidate.provider}: ${inspection.format}`);
      return 'skipped';
    }
    const format: AssetFormat = detected;

    const manifest = this.loadManifest();
    const sha256 = crypto.createHash('sha256').update(body).digest('hex');

    // Same bytes already downloaded under another query: reuse, do not duplicate.
    const existing = manifest.find((entry) => entry.sha256 === sha256);
    if (existing) return 'reused';

    // Sanitising an SVG (or tinting a PhyloPic silhouette) changes the bytes. The
    // untouched download is kept first, so the source copy always exists.
    let originalPath: string | undefined;
    if (!body.equals(raw)) {
      const rawSha = crypto.createHash('sha256').update(raw).digest('hex');
      fs.mkdirSync(config.assets.originalsDir, { recursive: true });
      const originalName = `${rawSha.slice(0, 16)}.${candidate.format}`;
      fs.writeFileSync(path.join(config.assets.originalsDir, originalName), raw);
      originalPath = path.join('originals', originalName).split(path.sep).join('/');
    }

    let sourceFileName: string | undefined;
    try {
      const name = decodeURIComponent(path.basename(new URL(candidate.url).pathname));
      if (name) sourceFileName = name.slice(0, 120);
    } catch {
      sourceFileName = undefined;
    }

    fs.mkdirSync(config.assets.autoAssetsDir, { recursive: true });
    // Name by the asset's own title, not the search query. The local matcher and
    // verifier read tokens from the file name, so query-based names would make
    // every downloaded file look like it matched the query by definition.
    const stem = (slugify(candidate.name) || slugify(candidate.id) || 'asset').slice(0, 60);
    const fileName = `${stem}-${sha256.slice(0, 8)}.${format}`;
    const filePath = path.join(config.assets.autoAssetsDir, fileName);
    fs.writeFileSync(filePath, body);

    manifest.push({
      query,
      provider: candidate.provider,
      id: candidate.id,
      name: candidate.name,
      relativePath: path.join('auto', fileName).split(path.sep).join('/'),
      format,
      bytes: body.byteLength,
      sha256,
      license: candidate.license,
      downloadedAt: new Date().toISOString(),
      ...(candidate.author ? { author: candidate.author } : {}),
      ...(candidate.sourceUrl ? { sourceUrl: candidate.sourceUrl } : {}),
      ...(inspection.width ? { width: inspection.width } : {}),
      ...(inspection.height ? { height: inspection.height } : {}),
      ...(inspection.hasAlpha !== null ? { transparent: inspection.hasAlpha } : {}),
      licenseAssessment: {
        commercialUse: assessment.commercialUse,
        modification: assessment.modification,
        attributionRequired: assessment.attributionRequired,
        reason: assessment.reason,
      },
      ...(originalPath ? { originalPath } : {}),
      ...(sourceFileName ? { sourceFileName } : {}),
    });
    this.saveManifest(manifest);

    // Unsplash's API guidelines require reporting a download. Best-effort: a
    // failed ping must not undo a file that is already stored.
    if (candidate.provider === 'unsplash' && candidate.downloadLocation) {
      await trackUnsplashDownload(
        candidate.downloadLocation,
        config.assets.unsplashAccessKey,
        (url, init) => this.fetchJson(url, init),
      );
    }

    logSuccess(
      'Assets',
      `${candidate.provider} "${query}" -> ${fileName} ` +
        `(${candidate.license.name}${candidate.license.attribution ? `, ${candidate.license.attribution}` : ''})`,
    );

    return 'downloaded';
  }

  private loadManifest(): AssetManifestEntry[] {
    if (this.manifest) return this.manifest;

    try {
      const parsed = JSON.parse(
        fs.readFileSync(config.assets.manifestPath, 'utf-8'),
      ) as unknown;
      this.manifest = Array.isArray(parsed)
        ? parsed.filter((entry): entry is AssetManifestEntry => (
            typeof entry === 'object' && entry !== null && typeof (entry as AssetManifestEntry).sha256 === 'string'
          ))
        : [];
    } catch {
      this.manifest = [];
    }

    return this.manifest;
  }

  private saveManifest(manifest: AssetManifestEntry[]): void {
    try {
      fs.mkdirSync(config.assets.cacheDir, { recursive: true });
      fs.writeFileSync(config.assets.manifestPath, JSON.stringify(manifest, null, 2), 'utf-8');
    } catch (err) {
      logWarn('Assets', `Could not write the asset manifest: ${message(err)}`);
    }
  }

  /** Human-readable licence list, required by CC BY-SA / CC BY sources. */
  private writeCredits(): void {
    const manifest = this.loadManifest();
    if (manifest.length === 0) return;

    const lines = [
      'Anupam Classes — downloaded artwork credits',
      '',
      'Downloaded automatically for use inside generated videos.',
      'Reused files are listed once; keep this file with the assets.',
      '',
      ...manifest.map((entry) => {
        const parts = [
          `${entry.relativePath}`,
          `— ${entry.provider}: ${entry.id}`,
          `(${entry.license.name})`,
        ];
        if (entry.license.attribution) parts.push(`by ${entry.license.attribution}`);
        if (entry.license.url) parts.push(entry.license.url);
        return parts.join(' ');
      }),
      '',
    ];

    try {
      fs.mkdirSync(config.assets.autoAssetsDir, { recursive: true });
      fs.writeFileSync(config.assets.creditsPath, lines.join('\n'), 'utf-8');
    } catch (err) {
      logWarn('Assets', `Could not write credits file: ${message(err)}`);
    }
  }

  private readSearchCache(query: string, allowStale = false): AssetCandidate[] | null {
    const cache = this.loadSearchCache();
    const entry = cache[`${SEARCH_CACHE_VERSION}:${query}`];
    if (!entry) return null;
    if (!allowStale && Date.now() - entry.at > config.assets.searchCacheTtlMs) return null;
    return entry.candidates;
  }

  private writeSearchCache(query: string, candidates: AssetCandidate[]): void {
    const cache = this.loadSearchCache();
    cache[`${SEARCH_CACHE_VERSION}:${query}`] = { at: Date.now(), candidates };
    try {
      fs.mkdirSync(config.assets.cacheDir, { recursive: true });
      fs.writeFileSync(config.assets.searchCachePath, JSON.stringify(cache, null, 2), 'utf-8');
    } catch {
      // Search caching is an optimisation only.
    }
  }

  private loadSearchCache(): Record<string, SearchCacheEntry> {
    if (this.searchCache) return this.searchCache;

    try {
      const parsed = JSON.parse(
        fs.readFileSync(config.assets.searchCachePath, 'utf-8'),
      ) as unknown;
      this.searchCache =
        typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
          ? (parsed as Record<string, SearchCacheEntry>)
          : {};
    } catch {
      this.searchCache = {};
    }

    return this.searchCache;
  }

  // ---- http ------------------------------------------------------------

  private async fetchJson<T>(url: string, init?: RequestInit): Promise<T | null> {
    const raw = await this.fetchBuffer(url, MAX_JSON_BYTES, init);
    if (!raw) return null;

    try {
      return JSON.parse(raw.toString('utf-8')) as T;
    } catch (err) {
      logWarn('Assets', `Invalid JSON from ${url}: ${message(err)}`);
      return null;
    }
  }

  /** One serial request at a time to Wikimedia; bursty clients get HTTP 429. */
  private async paceWikimediaRequest(url: string): Promise<void> {
    const host = this.hostOf(url);
    if (!host || !this.isWikimediaHost(host)) return;

    const wait = this.lastWikimediaRequestAt + WIKIMEDIA_MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await delay(wait);
    this.lastWikimediaRequestAt = Date.now();
  }

  private hostOf(url: string): string | null {
    try {
      return new URL(url).hostname.toLowerCase();
    } catch {
      return null;
    }
  }

  private isWikimediaHost(host: string): boolean {
    return host === 'wikimedia.org' || host.endsWith('.wikimedia.org');
  }

  /**
   * GET with a hard deadline, per-host cooldown and bounded exponential
   * backoff. A 429 with a short Retry-After is retried in place; a long one
   * puts the host to sleep so callers can use cached or alternative artwork
   * instead of stalling the job.
   */
  private async fetchBuffer(
    url: string,
    maxBytes: number,
    init?: RequestInit,
  ): Promise<Buffer | null> {
    if (typeof fetch !== 'function') return null;

    const host = this.hostOf(url);
    if (host && Date.now() < (this.hostBlockedUntil.get(host) ?? 0)) {
      this.failedHosts.add(host);
      return null;
    }

    for (let attempt = 1; attempt <= MAX_FETCH_ATTEMPTS; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), config.assets.timeoutMs);
      let retryable = true;

      try {
        await this.paceWikimediaRequest(url);

        const response = await fetch(url, {
          ...init,
          signal: controller.signal,
          headers: {
            ...((init?.headers as Record<string, string> | undefined) ?? {}),
            'User-Agent': USER_AGENT,
            Accept: '*/*',
          },
          redirect: 'follow',
        });

        if (!response.ok) {
          const status = response.status;
          const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));

          if (status === 429) {
            if (
              retryAfterMs !== null &&
              retryAfterMs <= MAX_INLINE_RETRY_MS &&
              attempt < MAX_FETCH_ATTEMPTS
            ) {
              await delay(retryDelayMs(attempt, retryAfterMs));
              continue;
            }

            if (host) {
              const fallback = this.isWikimediaHost(host)
                ? WIKIMEDIA_COOLDOWN_MS
                : PROVIDER_COOLDOWN_MS;
              const minimum = this.isWikimediaHost(host) ? 30_000 : 10_000;
              const cooldown = Math.min(
                fallback,
                Math.max(minimum, retryAfterMs ?? fallback),
              );
              this.hostBlockedUntil.set(host, Date.now() + cooldown);
              this.failedHosts.add(host);
              logWarn(
                'Assets',
                `${host} rate-limited (HTTP 429); cooling down for ` +
                  `${Math.round(cooldown / 1000)}s and using cached or alternative artwork`,
              );
            }
            return null;
          }

          retryable = status >= 500;
          if (retryable && attempt < MAX_FETCH_ATTEMPTS) {
            await delay(retryDelayMs(attempt, retryAfterMs));
            continue;
          }
          throw new Error(`HTTP ${status}`);
        }

        const declared = Number(response.headers.get('content-length') ?? '0');
        if (Number.isFinite(declared) && declared > maxBytes) {
          logWarn('Assets', `Skipping oversized response (${declared} bytes): ${redactUrl(url)}`);
          return null;
        }

        const buffer = Buffer.from(await response.arrayBuffer());
        if (buffer.byteLength === 0 || buffer.byteLength > maxBytes) return null;
        return buffer;
      } catch (err) {
        const timedOut = controller.signal.aborted;
        if (attempt === MAX_FETCH_ATTEMPTS || !retryable || timedOut) {
          if (host) this.failedHosts.add(host);
          logWarn('Assets', `Download failed: ${redactUrl(url)} — ${message(err)}`);
          return null;
        }
        await delay(retryDelayMs(attempt, null));
      } finally {
        clearTimeout(timer);
      }
    }

    return null;
  }
}

export const assetDiscovery = new AssetDiscoveryService();
