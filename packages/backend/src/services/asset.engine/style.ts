import type { ContentAnalysis } from '@edumotion/shared';
import type { ProviderCandidate } from './providers/base.js';
import type { AssetType, VisualStyle, VisualStyleProfile } from './types.js';

/**
 * One visual style per video.
 *
 * Mixing a 3D character, a flat vector and a stock photo in the same video reads
 * as a mistake, so the profile is fixed once from the video's own config and
 * analysis, and every candidate is ranked against it. No topic is hard-coded:
 * the signals are the animation theme and the analysis's own style/domain words.
 */

export interface StyleInput {
  animationTheme?: string;
  analysis?: Pick<ContentAnalysis, 'visualStyle' | 'domain'> | null;
  /** Explicit override, from a caller that knows better (e.g. tests). */
  style?: VisualStyle;
}

const PHOTO_SIGNAL = /\b(photo\w*|realis\w*|realism|documentary|archive|archival|historical|cinematic|3d render)\b/i;
const DIAGRAM_SIGNAL = /\b(diagram|schematic|technical|anatomy|anatom\w*|cross.?section|scientific|blueprint|infographic|labell?ed)\b/i;

function styleFromTheme(theme: string | undefined): VisualStyle {
  switch ((theme ?? '').trim().toLowerCase()) {
    case 'minimal':
      return 'minimal_line';
    case 'playful':
      return 'playful_illustration';
    case 'modern':
    case 'educational':
    default:
      return 'modern_flat_illustration';
  }
}

function baseProfile(style: VisualStyle): VisualStyleProfile {
  switch (style) {
    case 'playful_illustration':
      return {
        style,
        colorPalette: 'vibrant',
        background: 'clean',
        characterStyle: 'friendly minimal vector characters',
        preferredAssetTypes: ['illustration', 'icon', 'scientific_diagram'],
        preferredFormats: ['svg', 'png', 'webp'],
        allowPhotographs: false,
        rationale: 'Playful theme: bright flat vectors keep the video consistent.',
      };
    case 'minimal_line':
      return {
        style,
        colorPalette: 'muted',
        background: 'transparent',
        characterStyle: 'line-art characters only',
        preferredAssetTypes: ['icon', 'illustration', 'scientific_diagram'],
        preferredFormats: ['svg', 'png'],
        allowPhotographs: false,
        rationale: 'Minimal theme: line icons and transparent vectors only.',
      };
    case 'photorealistic':
      return {
        style,
        colorPalette: 'consistent',
        background: 'photographic',
        characterStyle: 'real people and real objects',
        preferredAssetTypes: ['photograph', 'historical_photograph', 'scientific_diagram'],
        preferredFormats: ['jpg', 'webp', 'png'],
        allowPhotographs: true,
        rationale: 'The content calls for photographic or archival imagery.',
      };
    case 'historical_archive':
      return {
        style,
        colorPalette: 'muted',
        background: 'photographic',
        characterStyle: 'archival subjects, no modern vectors',
        preferredAssetTypes: ['historical_photograph', 'scientific_diagram', 'map', 'illustration'],
        preferredFormats: ['jpg', 'png', 'svg'],
        allowPhotographs: true,
        rationale: 'Historical content: period photographs, plates and maps over flat vectors.',
      };
    case 'modern_flat_illustration':
    case 'mixed':
    default:
      return {
        style: style === 'mixed' ? 'mixed' : 'modern_flat_illustration',
        colorPalette: 'consistent',
        background: 'clean',
        characterStyle: 'minimal vector characters',
        preferredAssetTypes: ['illustration', 'scientific_diagram', 'icon'],
        preferredFormats: ['svg', 'png', 'webp'],
        allowPhotographs: style === 'mixed',
        rationale: 'Modern educational theme: flat vectors and clean diagrams.',
      };
  }
}

/**
 * Build the video's style profile. Analysis is allowed to override the theme
 * when it clearly asks for photographs or historical material; otherwise the
 * theme decides so the result stays consistent.
 */
export function buildStyleProfile(input: StyleInput = {}): VisualStyleProfile {
  const analysisStyle = input.analysis?.visualStyle ?? '';
  const domain = (input.analysis?.domain ?? '').toLowerCase();

  if (input.style) return baseProfile(input.style);

  if (PHOTO_SIGNAL.test(analysisStyle)) {
    const historical =
      /histor|archive|archival|ancient|period/i.test(analysisStyle) ||
      /history|archaeolog|geograph/i.test(domain);
    return baseProfile(historical ? 'historical_archive' : 'photorealistic');
  }

  const profile = baseProfile(styleFromTheme(input.animationTheme));

  // Scientific content is diagram-first even inside a flat-illustration video.
  if (DIAGRAM_SIGNAL.test(analysisStyle) || /scien|biolog|physic|chemistry|astronom|medic/i.test(domain)) {
    return {
      ...profile,
      preferredAssetTypes: [
        'scientific_diagram',
        ...profile.preferredAssetTypes.filter((type) => type !== 'scientific_diagram'),
      ],
      rationale: `${profile.rationale} Scientific content favours accurate labelled diagrams.`,
    };
  }

  return profile;
}

/** How one candidate was drawn, for style comparison. */
export function classifyCandidateStyle(candidate: ProviderCandidate): AssetType {
  if (candidate.provider === 'pexels' || candidate.provider === 'unsplash') return 'photograph';
  if (candidate.provider === 'openverse' || candidate.provider === 'nasa') return 'photograph';
  if (candidate.provider === 'met' || candidate.provider === 'cleveland') return 'historical_photograph';
  if (candidate.provider === 'phylopic' || candidate.provider === 'bhl') return 'scientific_diagram';

  if (candidate.provider === 'wikimedia') {
    const looksLikeDiagram = candidate.format === 'svg' ||
      candidate.tags.some((tag) => /diagram|chart|map|illustration|drawing|plate|schematic/.test(tag));
    return looksLikeDiagram ? 'scientific_diagram' : 'photograph';
  }

  if (candidate.provider === 'clipart') return 'illustration';
  if (candidate.provider === 'flaticon') return 'icon';
  if (candidate.provider === 'openmoji') return 'illustration';
  if (candidate.provider === 'iconify') return candidate.colorful ? 'illustration' : 'icon';
  return 'illustration';
}

/**
 * 0 = clashes with the profile, 1 = exactly the style the video uses.
 * Diagrams are never fully punished: educational accuracy outranks decoration.
 */
export function styleMatchScore(profile: VisualStyleProfile, candidate: ProviderCandidate): number {
  const kind = classifyCandidateStyle(candidate);

  if (kind === 'photograph' || kind === 'historical_photograph') {
    if (!profile.allowPhotographs) return 0.15;
    return profile.style === 'historical_archive' && kind === 'historical_photograph' ? 1 : 0.9;
  }

  if (kind === 'icon') {
    return profile.style === 'minimal_line' ? 1 : 0.55;
  }

  if (kind === 'scientific_diagram') {
    return 0.9;
  }

  // A flat illustration.
  if (profile.style === 'photorealistic') return 0.25;
  if (profile.style === 'historical_archive') return 0.5;
  return profile.style === 'minimal_line' ? 0.6 : 1;
}
