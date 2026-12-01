import type { AssetProviderId } from '../asset.discovery.js';

/**
 * Every source the project knows about, split by what is actually possible.
 *
 * `INTEGRATED_SOURCES` have a real adapter and are searched automatically (some
 * need a key). `MANUAL_SOURCES` publish no usable public API — Storyset,
 * unDraw, DrawKit, ManyPixels, Blush, LottieFiles and friends either state that
 * explicitly or prohibit automated access — so for those the honest fallback is
 * a labelled deep link the user can open themselves. Nothing here downloads from
 * a site that does not offer an API.
 */

export type SourceCategory = 'illustration' | 'svg' | 'photograph' | 'scientific' | 'animation' | 'icon';

export interface IntegratedSourceInfo {
  id: AssetProviderId;
  label: string;
  category: SourceCategory;
  /** True when the adapter does nothing without a key. */
  requiresCredentials: boolean;
  credentialEnv?: string;
  docsUrl?: string;
  note: string;
}

export const INTEGRATED_SOURCES: readonly IntegratedSourceInfo[] = [
  {
    id: 'openmoji',
    label: 'OpenMoji',
    category: 'svg',
    requiresCredentials: false,
    docsUrl: 'https://openmoji.org/',
    note: 'Colour emoji SVGs from the official OpenMoji data on jsDelivr (CC BY-SA 4.0).',
  },
  {
    id: 'iconify',
    label: 'Iconify',
    category: 'icon',
    requiresCredentials: false,
    docsUrl: 'https://iconify.design/',
    note: 'Vector icons and emoji sets from many open icon libraries, each with its own licence.',
  },
  {
    id: 'wikimedia',
    label: 'Wikimedia Commons',
    category: 'scientific',
    requiresCredentials: false,
    docsUrl: 'https://commons.wikimedia.org/',
    note: 'Diagrams, labelled plates and photographs; licence comes from each file page.',
  },
  {
    id: 'openverse',
    label: 'Openverse',
    category: 'photograph',
    requiresCredentials: false,
    docsUrl: 'https://openverse.org/',
    note: 'CC-licensed photos aggregated from many archives and museums.',
  },
  {
    id: 'met',
    label: 'The Met Open Access',
    category: 'scientific',
    requiresCredentials: false,
    docsUrl: 'https://www.metmuseum.org/about-the-met/policies-and-documents/open-access',
    note: 'CC0 museum artwork and historical objects.',
  },
  {
    id: 'cleveland',
    label: 'Cleveland Museum of Art',
    category: 'scientific',
    requiresCredentials: false,
    docsUrl: 'https://www.clevelandart.org/open-access',
    note: 'CC0 open-access collection images.',
  },
  {
    id: 'nasa',
    label: 'NASA Image and Video Library',
    category: 'scientific',
    requiresCredentials: false,
    docsUrl: 'https://images.nasa.gov/',
    note: 'Space and Earth-science imagery, NASA public domain (credit NASA).',
  },
  {
    id: 'phylopic',
    label: 'PhyloPic',
    category: 'scientific',
    requiresCredentials: false,
    docsUrl: 'https://www.phylopic.org/',
    note: 'Species silhouettes (SVG) under public-domain or CC licences.',
  },
  {
    id: 'bhl',
    label: 'Biodiversity Heritage Library',
    category: 'scientific',
    requiresCredentials: true,
    credentialEnv: 'BHL_API_KEY',
    docsUrl: 'https://www.biodiversitylibrary.org/getapikey.aspx',
    note: 'Public-domain illustration plates; needs a free API key and must be listed in ASSET_PROVIDERS.',
  },
  {
    id: 'pexels',
    label: 'Pexels',
    category: 'photograph',
    requiresCredentials: true,
    credentialEnv: 'PEXELS_API_KEY',
    docsUrl: 'https://www.pexels.com/api/documentation',
    note: 'Stock photography via the official API; credit the photographer and link the photo page.',
  },
  {
    id: 'unsplash',
    label: 'Unsplash',
    category: 'photograph',
    requiresCredentials: true,
    credentialEnv: 'UNSPLASH_ACCESS_KEY',
    docsUrl: 'https://unsplash.com/documentation',
    note: 'Stock photography via the official API; demo keys allow 50 requests/hour.',
  },
  {
    id: 'flaticon',
    label: 'Flaticon',
    category: 'icon',
    requiresCredentials: true,
    credentialEnv: 'FLATICON_API_KEY',
    docsUrl: 'https://api.flaticon.com/v3/docs',
    note: 'Vector icons via the documented v3 API; free-plan items require attribution.',
  },
  {
    id: 'clipart',
    label: 'clipart.free',
    category: 'illustration',
    requiresCredentials: true,
    credentialEnv: 'CLIPART_API_KEY',
    docsUrl: 'https://clipart.free/api',
    note: 'CC0 clipart via the clipart.free search API; needs a free API key.',
  },
];

export interface ManualSource {
  id: string;
  name: string;
  site: string;
  category: SourceCategory;
  /** Licence summary shown next to the link; check the item page before use. */
  license: string;
  licenseUrl?: string;
  note: string;
  /** Labelled fallback: the user retrieves the file themselves. */
  requiresManualDownload: true;
  searchUrl: (query: string) => string;
  /** True when the site has no keyword search at all (browse only). */
  browseOnly?: boolean;
}

function slug(query: string): string {
  return query
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

function encode(query: string): string {
  return encodeURIComponent(query.trim().slice(0, 120));
}

/**
 * Sources with no public search API. Each entry is a search/browse link only —
 * the engine never fetches, scrapes or hotlinks from these sites.
 */
export const MANUAL_SOURCES: readonly ManualSource[] = [
  {
    id: 'storyset',
    name: 'Storyset',
    site: 'https://storyset.com/',
    category: 'illustration',
    license: 'Free with attribution (Freepik); premium packs need a subscription.',
    licenseUrl: 'https://storyset.com/terms',
    note: 'Customisable flat illustrations. No public API; open the search link and download manually.',
    requiresManualDownload: true,
    searchUrl: (query) => `https://storyset.com/search?q=${encode(query)}`,
  },
  {
    id: 'undraw',
    name: 'unDraw',
    site: 'https://undraw.co/illustrations',
    category: 'illustration',
    license: 'unDraw licence: free personal and commercial use, attribution not required.',
    licenseUrl: 'https://undraw.co/license',
    note: 'Recolourable SVG illustrations. No public API; download from the site.',
    requiresManualDownload: true,
    searchUrl: (query) => `https://undraw.co/search?q=${encode(query)}`,
  },
  {
    id: 'drawkit',
    name: 'DrawKit',
    site: 'https://www.drawkit.com/',
    category: 'illustration',
    license: 'DrawKit licence per pack; check the pack page.',
    licenseUrl: 'https://www.drawkit.com/license',
    note: 'Illustration packs and individual scenes. No public API.',
    requiresManualDownload: true,
    searchUrl: (query) => `https://www.drawkit.com/search?q=${encode(query)}`,
  },
  {
    id: 'manypixels',
    name: 'ManyPixels',
    site: 'https://www.manypixels.co/gallery',
    category: 'illustration',
    license: 'ManyPixels free licence; check the gallery page for attribution terms.',
    licenseUrl: 'https://www.manypixels.co/gallery',
    note: 'Free gallery of flat illustrations. No public API.',
    requiresManualDownload: true,
    searchUrl: (query) => `https://www.manypixels.co/gallery?search=${encode(query)}`,
  },
  {
    id: 'icons8-ouch',
    name: 'Icons8 Ouch',
    site: 'https://icons8.com/illustrations',
    category: 'illustration',
    license: 'Icons8 licence: free with a link to Icons8, paid plans remove it.',
    licenseUrl: 'https://icons8.com/license',
    note: 'Illustration packs. The Icons8 API is keyed and plan-dependent, so this stays a manual link.',
    requiresManualDownload: true,
    searchUrl: (query) => `https://icons8.com/illustrations?search=${encode(query)}`,
  },
  {
    id: 'blush',
    name: 'Blush',
    site: 'https://blush.design/',
    category: 'illustration',
    license: 'Blush licence per collection; check the collection page.',
    licenseUrl: 'https://blush.design/license',
    note: 'Mix-and-match illustration collections. No documented public search API.',
    requiresManualDownload: true,
    searchUrl: (query) => `https://blush.design/search?query=${encode(query)}`,
  },
  {
    id: 'openclipart',
    name: 'Openclipart',
    site: 'https://openclipart.org/',
    category: 'svg',
    license: 'Public domain (CC0) — openclipart.org',
    licenseUrl: 'https://openclipart.org/',
    note: 'Open clipart library. The site no longer exposes an unauthenticated JSON search, so this is a manual browse link.',
    requiresManualDownload: true,
    searchUrl: (query) => `https://openclipart.org/search/?query=${encode(query)}`,
  },
  {
    id: 'svgrepo',
    name: 'SVG Repo',
    site: 'https://www.svgrepo.com/',
    category: 'svg',
    license: 'Per-icon licence (CC0, MIT, and others); check each icon page.',
    licenseUrl: 'https://www.svgrepo.com/licenses',
    note: 'Large SVG collection. No public API and the site blocks automated access.',
    requiresManualDownload: true,
    searchUrl: (query) => `https://www.svgrepo.com/vectors/${slug(query) || 'vector'}/`,
  },
  {
    id: 'openpeeps',
    name: 'Open Peeps',
    site: 'https://www.openpeeps.com/',
    category: 'illustration',
    license: 'CC0 1.0 — public domain.',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    note: 'Hand-drawn people library with no search API; browse and download.',
    requiresManualDownload: true,
    searchUrl: () => 'https://www.openpeeps.com/',
    browseOnly: true,
  },
  {
    id: 'humaaans',
    name: 'Humaaans',
    site: 'https://www.humaaans.com/',
    category: 'illustration',
    license: 'Humaaans licence: free personal and commercial use; check the site.',
    licenseUrl: 'https://www.humaaans.com/',
    note: 'Mix-and-match human illustrations, no API. Browse only.',
    requiresManualDownload: true,
    searchUrl: () => 'https://www.humaaans.com/',
    browseOnly: true,
  },
  {
    id: 'lottiefiles',
    name: 'LottieFiles',
    site: 'https://lottiefiles.com/',
    category: 'animation',
    license: 'Lottie Simple License: commercial use and modification allowed; no standalone redistribution.',
    licenseUrl: 'https://lottiefiles.com/page/license',
    note: 'LottieFiles states it has no public API for free animation search/download; browse manually.',
    requiresManualDownload: true,
    searchUrl: (query) => `https://lottiefiles.com/free-animations/${slug(query) || 'animation'}`,
  },
  {
    id: 'lordicon',
    name: 'Lordicon',
    site: 'https://lordicon.com/',
    category: 'animation',
    license: 'Free animated icons require attribution; premium removes it.',
    licenseUrl: 'https://lordicon.com/license',
    note: 'Animated icons; no public search API.',
    requiresManualDownload: true,
    searchUrl: (query) => `https://lordicon.com/icons?search=${encode(query)}`,
  },
  {
    id: 'rive',
    name: 'Rive',
    site: 'https://rive.app/',
    category: 'animation',
    license: 'Per-file licence on the community page; check before use.',
    licenseUrl: 'https://rive.app/community/',
    note: 'Interactive .riv animations; no public search API and no renderer support yet.',
    requiresManualDownload: true,
    searchUrl: (query) => `https://rive.app/community/search?q=${encode(query)}`,
  },
  {
    id: 'mixkit',
    name: 'Mixkit',
    site: 'https://mixkit.co/',
    category: 'animation',
    license: 'Mixkit licence: free for commercial use, no attribution required.',
    licenseUrl: 'https://mixkit.co/license/',
    note: 'Stock video clips and music. No public API; keywords map to a category page.',
    requiresManualDownload: true,
    searchUrl: (query) => `https://mixkit.co/free-stock-video/${slug(query) || 'video'}/`,
  },
];

/** Manual search links for a phrase, for the UI's "browse other sources" panel. */
export function manualSourceLinks(query: string): Array<{
  id: string;
  name: string;
  site: string;
  category: SourceCategory;
  license: string;
  licenseUrl?: string;
  note: string;
  browseOnly: boolean;
  searchUrl: string;
}> {
  const trimmed = query.trim().slice(0, 120);
  if (!trimmed) return [];
  return MANUAL_SOURCES.map((source) => ({
    id: source.id,
    name: source.name,
    site: source.site,
    category: source.category,
    license: source.license,
    ...(source.licenseUrl ? { licenseUrl: source.licenseUrl } : {}),
    note: source.note,
    browseOnly: source.browseOnly === true,
    searchUrl: source.searchUrl(trimmed),
  }));
}
