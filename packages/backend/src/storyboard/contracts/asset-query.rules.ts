import type { ContentAnalysis } from '@edumotion/shared';
import {
  compactQuery,
  isPartTerm,
  isUsableQuery,
} from '../../services/asset.discovery.js';

/**
 * Rules for the searches visual direction (stage 3) proposes.
 *
 * The model suggests phrases; this module decides whether a provider could
 * actually answer them. Nothing here changes asset discovery: whatever
 * survives is handed over in the existing `scene.assetQueries` field, and the
 * provider grammar (`compactQuery`, `isUsableQuery`) stays the single source of
 * truth for what a query may look like.
 */

/** Most searches one scene may keep. */
export const MAX_SCENE_QUERIES = 3;

/**
 * Abstract nouns that describe the lesson rather than a picture. Providers
 * answer "process" or "concept" with unrelated stock photos, which then pass a
 * relevance check only because every candidate is equally wrong.
 */
const ABSTRACT_TERMS = new Set([
  'abstract', 'advantage', 'benefit', 'change', 'concept', 'conclusion',
  'difference', 'disadvantage', 'education', 'failure', 'goal', 'growth',
  'idea', 'importance', 'information', 'introduction', 'knowledge', 'learning',
  'lesson', 'meaning', 'method', 'overview', 'principle', 'process', 'purpose',
  'reason', 'relationship', 'result', 'similarity', 'success', 'summary',
  'system', 'theory', 'topic', 'understanding', 'value',
]);

function tokens(query: string): string[] {
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

/** A query is abstract when it names no object at all. */
export function isAbstractQuery(query: string): boolean {
  const words = tokens(query);
  return words.length === 0 || words.every((word) => ABSTRACT_TERMS.has(word));
}

/**
 * Clean one model-authored search into a provider query, or '' when it cannot
 * be searched. `subject` is the video's own subject ("cube"), used to anchor a
 * bare part word ("faces") the same way the asset pipeline does.
 */
export function normalizeAssetQuery(raw: string, subject = ''): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';

  // compactQuery strips the narration modifiers ("animated", "3D") and the
  // grammar words; a long descriptive phrase keeps only its content nouns.
  // One-letter words ("a cube") cannot help a provider match anything.
  const compact = (compactQuery(trimmed) || trimmed.toLowerCase())
    .split(/\s+/)
    .filter((word) => word.length > 1)
    .join(' ');
  if (!compact) return '';

  const anchor = subject.trim().toLowerCase();
  const anchored =
    anchor && isPartTerm(compact) && !compact.includes(anchor)
      ? `${anchor} ${compact}`
      : compact;

  if (isAbstractQuery(anchored)) return '';
  if (!isUsableQuery(anchored)) return '';
  return anchored;
}

/** Normalise, drop duplicates and cap one scene's searches. */
export function normalizeAssetQueries(raw: string[], subject = ''): string[] {
  const seen = new Set<string>();
  const queries: string[] = [];
  for (const value of raw) {
    const query = normalizeAssetQuery(value, subject);
    if (!query || seen.has(query)) continue;
    seen.add(query);
    queries.push(query);
    if (queries.length >= MAX_SCENE_QUERIES) break;
  }
  return queries;
}

/**
 * Stage 1's concrete candidates for the terms this scene is about. They are
 * preferred over the model's own key terms, because the analysis was fact
 * checked against the narration.
 */
function analysisCandidates(
  terms: string[],
  analysis?: ContentAnalysis | null,
): string[] {
  if (!analysis) return [];
  const candidates: string[] = [];
  for (const term of terms) {
    const needle = term.trim().toLowerCase();
    if (!needle) continue;
    for (const entry of analysis.keyTerms) {
      const haystack = entry.term.trim().toLowerCase();
      if (!haystack) continue;
      if (!haystack.includes(needle) && !needle.includes(haystack)) continue;
      candidates.push(...entry.visualCandidates);
    }
  }
  return candidates;
}

export interface SceneQuerySource {
  sceneId: string;
  keyTerms: string[];
  assetQueries: string[];
  primaryVisual?: string;
}

export interface ResolvedSceneQueries {
  /** The tier the scene will use: its own searches, or the first fallback. */
  queries: string[];
  /** Every valid tier in preference order, for collision fallback. */
  tiers: string[][];
  notes: string[];
}

/**
 * Search candidates for one scene, in preference order: the model's own
 * queries, then stage 1's visual candidates, then the model's key terms, then
 * the primary visual as a last resort.
 *
 * The tiers are kept apart, not flattened, so a scene normally uses its own
 * searches only. A later tier is consulted only when an earlier scene already
 * used this scene's searches.
 */
export function resolveSceneAssetQueries(
  source: SceneQuerySource,
  analysis?: ContentAnalysis | null,
): ResolvedSceneQueries {
  const subject = analysis?.topic ?? '';
  const notes: string[] = [];

  const tiers = [
    normalizeAssetQueries(source.assetQueries, subject),
    normalizeAssetQueries(analysisCandidates(source.keyTerms, analysis), subject),
    normalizeAssetQueries(source.keyTerms, subject),
    normalizeAssetQueries(
      source.primaryVisual ? [source.primaryVisual] : [],
      subject,
    ),
  ].filter((tier) => tier.length > 0);

  const queries = tiers[0] ?? [];
  if (queries.length === 0) {
    notes.push(`${source.sceneId} has no searchable asset query`);
  }

  return { queries, tiers, notes };
}

/**
 * Resolve every scene at once and drop searches already used by an earlier
 * scene. A duplicate search returns the same picture twice, so a later scene
 * falls through to its next tier instead of repeating one; when nothing
 * distinct is left, asset discovery derives a query from the visual brief.
 */
export function collectSceneAssetQueries(
  scenes: SceneQuerySource[],
  analysis?: ContentAnalysis | null,
): Map<string, string[]> {
  const used = new Set<string>();
  const resolved = new Map<string, string[]>();

  for (const scene of scenes) {
    const { tiers } = resolveSceneAssetQueries(scene, analysis);
    const distinct = tiers
      .map((tier) => tier.filter((query) => !used.has(query)))
      .find((tier) => tier.length > 0);
    const kept = (distinct ?? []).slice(0, MAX_SCENE_QUERIES);
    for (const query of kept) used.add(query);
    resolved.set(scene.sceneId, kept);
  }

  return resolved;
}
