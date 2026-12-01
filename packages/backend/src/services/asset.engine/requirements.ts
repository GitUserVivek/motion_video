import type { SceneInstruction } from '@edumotion/shared';
import { buildSceneAssetQueries, isUsableQuery } from '../asset.discovery.js';
import type {
  AssetType,
  VisualRequirement,
  VisualStyleProfile,
} from './types.js';

/**
 * Turn one storyboard scene into an explicit visual brief.
 *
 * Everything here is derived from the scene's own words and component — there is
 * no per-topic table. The same rules work for the heart, ancient Egypt, AI, the
 * solar system, climate change or electricity because they look for *visual
 * form* signals ("labelled", "cycle", "map", "animation") and use the scene's
 * nouns for the searches.
 */

const DIAGRAM_SIGNAL =
  /\b(diagram|schematic|labell?ed|labeled|cross.?section|anatomy|anatom\w*|structure|cycle|circuit|molecul\w*|atom\w*|cell\w*|organ\w*|equation|formula|graph|chart|system|process|mechanism)\b/i;
const HISTORY_SIGNAL =
  /\b(history|historical|ancient|empire|dynasty|century|bce|bc|ad\b|revolution|war|pharaoh|pyramid|archaeolog\w*|artifact|manuscript|period)\b/i;
const MAP_SIGNAL = /\b(map|atlas|geography|country|countries|continent|region|border|route|terrain)\b/i;
const PHOTO_SIGNAL =
  /\b(photo\w*|realistic|documentary|portrait|landscape|city|people|machine|device|photograph\w*)\b/i;
const ANIMATION_SIGNAL =
  /\b(animat\w*|motion|moving|spinning|rotating|orbiting|pumping|flowing|circulat\w*|transforming)\b/i;

const ANIMATED_COMPONENTS = new Set([
  'AnimatedDiagram',
  'ProcessFlow',
  'Timeline',
  'KineticTypography',
  'ObjectZoom',
  'NumberCounter',
]);

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Every word a scene makes visible: caption entries, bubble text and labels. */
export function sceneText(scene: SceneInstruction): string {
  const parts: string[] = [];
  for (const child of scene.children ?? []) {
    const entries = child.props['entries'];
    if (Array.isArray(entries)) {
      for (const entry of entries) {
        if (entry && typeof entry === 'object') {
          const value = text((entry as Record<string, unknown>)['text']);
          if (value) parts.push(value);
        }
      }
    }
    for (const key of ['text', 'title', 'subject', 'label', 'content', 'visualBrief']) {
      const value = text(child.props[key]);
      if (value) parts.push(value);
    }
  }
  if (scene.visualBrief) parts.push(scene.visualBrief);
  if (scene.concept) parts.push(scene.concept);
  for (const term of scene.keyTerms ?? []) parts.push(term);
  for (const query of scene.assetQueries ?? []) parts.push(query);
  return [...new Set(parts)].join(' ').replace(/\s+/g, ' ').trim();
}

/** The scene's leading idea, used as the human-readable concept. */
export function sceneConcept(scene: SceneInstruction): string {
  const brief = (scene.visualBrief ?? '').trim();
  if (brief) return brief.slice(0, 140);
  const terms = (scene.keyTerms ?? []).filter(Boolean).slice(0, 3).join(', ');
  if (terms) return terms;
  const caption = sceneText(scene);
  if (caption) {
    const first = caption.split(/(?<=[.!?।॥])\s+/)[0] ?? caption;
    return first.slice(0, 140);
  }
  return scene.concept?.trim() ?? scene.component;
}

/**
 * Which visual forms this scene needs, most specific first. Signals are generic
 * vocabulary about how an idea is shown, never a list of allowed topics.
 */
export function inferAssetTypes(
  scene: SceneInstruction,
  style: VisualStyleProfile,
): AssetType[] {
  const body = sceneText(scene);
  const haystack = `${body} ${scene.component}`;
  const types: AssetType[] = [];

  const push = (type: AssetType): void => {
    if (!types.includes(type)) types.push(type);
  };

  if (DIAGRAM_SIGNAL.test(haystack) || /Diagram|ConceptDiagram|ComparisonChart|HighlightedRegion/.test(scene.component)) {
    push('scientific_diagram');
  }
  if (HISTORY_SIGNAL.test(haystack)) {
    if (style.allowPhotographs) push('historical_photograph');
    push('illustration');
  }
  if (MAP_SIGNAL.test(haystack)) push('map');
  if (PHOTO_SIGNAL.test(haystack) && style.allowPhotographs) push('photograph');
  if (ANIMATION_SIGNAL.test(haystack) || ANIMATED_COMPONENTS.has(scene.component)) push('animation');

  if (style.preferredAssetTypes.includes('scientific_diagram') && style.style !== 'photorealistic') {
    // Educational science videos are diagram-first even when the scene does not
    // say "diagram" in words.
    push('scientific_diagram');
  }

  if (types.length === 0 || (!types.includes('illustration') && !types.includes('photograph') && !types.includes('historical_photograph'))) {
    push('illustration');
  }
  // A single, concrete noun is well served by an icon; a whole sentence is not.
  if (sceneConcept(scene).split(/\s+/).length <= 3) push('icon');

  return types.slice(0, 3);
}

/**
 * Structured requirements for one scene, including several search phrases.
 * Queries come from the existing scene-query builder (which already anchors
 * part-words to the video subject) plus the scene's own concept phrase.
 */
export function buildVisualRequirements(
  scene: SceneInstruction,
  options: {
    anchor?: string;
    style?: VisualStyleProfile;
    limit?: number;
  } = {},
): VisualRequirement {
  const style = options.style;
  const limit = Math.max(1, options.limit ?? 3);
  const assetTypes = style
    ? inferAssetTypes(scene, style)
    : (['illustration', 'scientific_diagram'] as AssetType[]);

  const concept = sceneConcept(scene);
  const queries = buildSceneAssetQueries(scene, limit + 1, options.anchor ?? '');
  if (concept && concept.split(/\s+/).length <= 5 && isUsableQuery(concept)) {
    const conceptSlug = concept.toLowerCase();
    if (!queries.some((query) => query.toLowerCase() === conceptSlug)) queries.unshift(concept);
  }

  const preferredFormats = [...new Set([
    ...(style?.preferredFormats ?? ['svg', 'png', 'webp']),
    ...(assetTypes.includes('animation') ? ['json'] : []),
  ])];

  const reason =
    `Scene “${scene.id}” names “${concept || scene.component}” and is best served by ` +
    `${assetTypes.join(' + ')}.`;

  return {
    sceneId: scene.id,
    concept,
    assetTypes,
    searchQueries: queries.slice(0, limit + 1),
    preferredFormats,
    reason,
  };
}

/** Requirements for a whole storyboard, with a deduplicated query list. */
export function buildStoryboardRequirements(
  scenes: SceneInstruction[],
  options: { anchor?: string; style?: VisualStyleProfile; limit?: number } = {},
): { requirements: VisualRequirement[]; queries: string[]; assetTypes: AssetType[] } {
  const requirements = scenes.map((scene) => buildVisualRequirements(scene, options));
  const queries: string[] = [];
  const seen = new Set<string>();
  for (const requirement of requirements) {
    for (const query of requirement.searchQueries) {
      const key = query.toLowerCase().trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      queries.push(query);
    }
  }
  const assetTypes: AssetType[] = [];
  for (const requirement of requirements) {
    for (const type of requirement.assetTypes) {
      if (!assetTypes.includes(type)) assetTypes.push(type);
    }
  }
  return { requirements, queries, assetTypes };
}
