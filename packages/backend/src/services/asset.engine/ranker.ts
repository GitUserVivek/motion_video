import type { AssetCandidate } from '../asset.discovery.js';
import { assessLicense, type LicenseAssessment, type LicensePolicy } from './licenses.js';
import type { ProviderCandidate } from './providers/base.js';
import { classifyCandidateStyle, styleMatchScore } from './style.js';
import type { AssetType, VisualStyleProfile } from './types.js';

/**
 * Explainable asset ranking.
 *
 * The first search result is not automatically the best picture. Every
 * candidate is scored on what the scene needs — semantic relevance, style fit,
 * educational/source accuracy, resolution, transparency, format, licence and
 * whether the file can actually be downloaded — and the reasons are kept so the
 * UI and the job report can say *why* an asset was chosen.
 */

export interface RankingContext {
  query?: string;
  style?: VisualStyleProfile;
  /** What the scene needs, most important first. */
  assetTypes?: AssetType[];
  preferredFormats?: string[];
  licensePolicy?: LicensePolicy;
}

export interface RankedCandidate {
  candidate: ProviderCandidate & { score: number };
  /** 0..1 final ranking score. */
  score: number;
  reasons: string[];
  /** True when the licence forbids use; the downloader must not persist it. */
  blocked: boolean;
  license: LicenseAssessment;
}

type RankableCandidate = ProviderCandidate & { score?: number };

const WEIGHTS = {
  relevance: 0.28,
  style: 0.2,
  accuracy: 0.15,
  license: 0.12,
  format: 0.1,
  resolution: 0.1,
  transparency: 0.05,
} as const;

/** Source reliability per desired visual type: facts first, decoration second. */
const SOURCE_ACCURACY: Record<AssetType, Partial<Record<string, number>>> = {
  scientific_diagram: {
    wikimedia: 0.95, nasa: 0.9, phylopic: 0.95, bhl: 0.95, met: 0.65, cleveland: 0.65,
    openverse: 0.55, pexels: 0.55, unsplash: 0.55, openmoji: 0.4, iconify: 0.45, flaticon: 0.5,
  },
  illustration: {
    openmoji: 1, iconify: 0.95, flaticon: 0.9, wikimedia: 0.7, openverse: 0.65,
    met: 0.6, cleveland: 0.6, nasa: 0.65, phylopic: 0.75, bhl: 0.7, pexels: 0.55, unsplash: 0.55,
  },
  icon: {
    iconify: 1, openmoji: 0.95, flaticon: 0.9, wikimedia: 0.55, openverse: 0.45,
    met: 0.4, cleveland: 0.4, nasa: 0.5, phylopic: 0.5, bhl: 0.5, pexels: 0.35, unsplash: 0.35,
  },
  photograph: {
    pexels: 0.95, unsplash: 0.95, openverse: 0.9, nasa: 0.85, wikimedia: 0.75,
    met: 0.7, cleveland: 0.7, flaticon: 0.4, openmoji: 0.35, iconify: 0.35, phylopic: 0.5, bhl: 0.6,
  },
  historical_photograph: {
    met: 1, cleveland: 1, bhl: 0.9, wikimedia: 0.85, openverse: 0.8, nasa: 0.6,
    pexels: 0.5, unsplash: 0.5, flaticon: 0.3, openmoji: 0.3, iconify: 0.3, phylopic: 0.4,
  },
  map: {
    wikimedia: 0.95, nasa: 0.85, openverse: 0.7, met: 0.65, cleveland: 0.65,
    bhl: 0.7, openmoji: 0.5, iconify: 0.5, flaticon: 0.5, pexels: 0.45, unsplash: 0.45, phylopic: 0.4,
  },
  animation: {
    iconify: 0.8, openmoji: 0.8, flaticon: 0.75, nasa: 0.7, wikimedia: 0.7,
    openverse: 0.6, pexels: 0.6, unsplash: 0.6, met: 0.4, cleveland: 0.4, phylopic: 0.5, bhl: 0.5,
  },
  background: {
    pexels: 0.9, unsplash: 0.9, openverse: 0.85, nasa: 0.8, wikimedia: 0.7,
    met: 0.6, cleveland: 0.6, openmoji: 0.3, iconify: 0.3, flaticon: 0.3, phylopic: 0.3, bhl: 0.4,
  },
};

function accuracyScore(candidate: RankableCandidate, assetTypes: AssetType[]): number {
  if (assetTypes.length === 0) return 0.7;
  return Math.max(
    ...assetTypes.map((type) => SOURCE_ACCURACY[type]?.[candidate.provider] ?? 0.55),
  );
}

function formatScore(candidate: RankableCandidate, preferredFormats: string[]): number {
  const format = candidate.format.toLowerCase();
  const preferred = preferredFormats.map((value) => value.toLowerCase());
  if (preferred.length === 0) return 0.75;
  if (preferred.includes(format)) return 1;
  // A vector is still usable when a raster was preferred, and vice versa.
  if (format === 'svg' || preferred.includes('svg')) return 0.8;
  if (format === 'json') return 0.6;
  return 0.55;
}

function resolutionScore(candidate: RankableCandidate): number {
  const width = candidate.width ?? 0;
  const height = candidate.height ?? 0;
  if (width <= 0 || height <= 0) return 0.55;
  const smallest = Math.min(width, height);
  if (smallest >= 1024) return 1;
  if (smallest >= 512) return 0.9;
  if (smallest >= 256) return 0.75;
  if (smallest >= 128) return 0.5;
  return 0.2;
}

function transparencyScore(candidate: RankableCandidate): number {
  if (candidate.format === 'svg') return 1;
  if (candidate.transparent === true) return 1;
  if (candidate.transparent === false) return 0.35;
  return 0.5;
}

function relevanceScore(candidate: RankableCandidate): number {
  const raw = typeof candidate.score === 'number' ? candidate.score : 0.6;
  return Math.min(1, Math.max(0, raw / 1.2));
}

function scoreToPercent(score: number): number {
  return Number(score.toFixed(3));
}

/**
 * Rank candidates best first. The returned list still contains blocked
 * candidates (flagged) so the audit can record why a good-looking file was
 * refused instead of it disappearing silently.
 */
export function rankAssetCandidates(
  candidates: RankableCandidate[],
  context: RankingContext = {},
): RankedCandidate[] {
  const style = context.style;
  const assetTypes = context.assetTypes ?? style?.preferredAssetTypes ?? [];
  const preferredFormats = context.preferredFormats ?? style?.preferredFormats ?? [];
  const policy = context.licensePolicy ?? 'strict';

  const seen = new Set<string>();
  const ranked: RankedCandidate[] = [];

  for (const candidate of candidates) {
    const relevance = relevanceScore(candidate);
    const styleScore = style ? styleMatchScore(style, candidate) : 0.8;
    const accuracy = accuracyScore(candidate, assetTypes);
    const license = assessLicense(candidate.license, policy);
    const licenseScore = license.verdict === 'blocked' ? 0 : license.verdict === 'attribution' ? 0.9 : 1;
    const format = formatScore(candidate, preferredFormats);
    const resolution = resolutionScore(candidate);
    const transparency = transparencyScore(candidate);

    let score =
      relevance * WEIGHTS.relevance +
      styleScore * WEIGHTS.style +
      accuracy * WEIGHTS.accuracy +
      licenseScore * WEIGHTS.license +
      format * WEIGHTS.format +
      resolution * WEIGHTS.resolution +
      transparency * WEIGHTS.transparency;

    const signature = `${candidate.provider}:${candidate.id}`;
    const duplicate = seen.has(signature);
    if (duplicate) score *= 0.85;
    seen.add(signature);

    const reasons: string[] = [];
    const query = context.query?.trim();
    if (query) {
      reasons.push(
        relevance >= 0.75
          ? `matches “${query}”`
          : `only partly matches “${query}”`,
      );
    }
    if (style) {
      if (styleScore >= 0.85) reasons.push(`fits the video's ${style.style} style`);
      else if (styleScore < 0.45) reasons.push(`clashes with the video's ${style.style} style`);
    }
    const kind = classifyCandidateStyle(candidate);
    reasons.push(
      accuracy >= 0.8
        ? `${candidate.provider} is reliable for ${kind}`
        : `weaker source fit for ${kind}`,
    );
    if (candidate.width && candidate.height) {
      reasons.push(`${candidate.width}×${candidate.height}`);
    } else {
      reasons.push('resolution not reported by the source');
    }
    if (candidate.transparent === true || candidate.format === 'svg') {
      reasons.push('transparent background');
    } else if (candidate.transparent === false) {
      reasons.push('opaque background');
    }
    reasons.push(license.reason);
    if (duplicate) reasons.push('duplicate of an earlier result');

    ranked.push({
      candidate: {
        ...candidate,
        score: typeof candidate.score === 'number' ? candidate.score : scoreToPercent(score),
      },
      score: scoreToPercent(score),
      reasons,
      blocked: license.verdict === 'blocked',
      license,
    });
  }

  ranked.sort((a, b) =>
    b.score - a.score ||
    (b.candidate.score ?? 0) - (a.candidate.score ?? 0) ||
    a.candidate.name.localeCompare(b.candidate.name),
  );
  return ranked;
}

/** Convenience: rank, then drop blocked licences. */
export function usableRankedCandidates(
  candidates: AssetCandidate[],
  context: RankingContext = {},
): RankedCandidate[] {
  return rankAssetCandidates(candidates, context).filter((entry) => !entry.blocked);
}
