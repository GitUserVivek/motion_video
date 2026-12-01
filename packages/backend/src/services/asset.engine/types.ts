/**
 * Engine-level types shared by the style profile, requirement extractor,
 * ranker and downloader. Keeping them here avoids a cycle between those
 * modules (the discovery service imports the engine, never the other way).
 */

/** The kind of picture a scene actually calls for. */
export type AssetType =
  | 'scientific_diagram'
  | 'illustration'
  | 'photograph'
  | 'historical_photograph'
  | 'map'
  | 'animation'
  | 'icon'
  | 'background';

/** Style of the whole video; every scene is ranked against it. */
export type VisualStyle =
  | 'modern_flat_illustration'
  | 'playful_illustration'
  | 'minimal_line'
  | 'photorealistic'
  | 'historical_archive'
  | 'mixed';

export interface VisualStyleProfile {
  style: VisualStyle;
  colorPalette: 'consistent' | 'muted' | 'vibrant';
  background: 'clean' | 'transparent' | 'photographic';
  characterStyle: string;
  preferredAssetTypes: AssetType[];
  preferredFormats: string[];
  /** False keeps stock photography out of a flat-illustration video. */
  allowPhotographs: boolean;
  /** Why this profile was chosen, shown in the asset report. */
  rationale: string;
}

/** What one storyboard scene needs, derived from its own text only. */
export interface VisualRequirement {
  sceneId: string;
  concept: string;
  assetTypes: AssetType[];
  searchQueries: string[];
  preferredFormats: string[];
  reason: string;
}
