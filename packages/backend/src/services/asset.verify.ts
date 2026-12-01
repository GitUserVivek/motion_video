import type { MatchedAsset } from './asset.library.js';

/**
 * Deterministic verification that an attached file represents the concept it is
 * assigned to. Downloaded artwork must name at least one scene key term; local
 * library artwork may be accepted by its icon/label match, but a backdrop or a
 * generic downloaded icon is rejected.
 *
 * Sharing a word with the scene is not enough. A file called "Mars Cube One" is
 * a spacecraft, not a geometric cube, and "Hierarchy of Control Pyramid" is a
 * workplace-safety chart, not a geometric pyramid. Those candidates name a
 * different *semantic field* than the scene discusses, so the verifier rejects
 * any candidate whose identity carries a field marker the scene never uses.
 * The field list is generic subject vocabulary, not a list of target topics.
 */
export interface AssetVerdict {
  accepted: boolean;
  reason: string;
  matchedTerms: string[];
  /** Semantic fields the candidate belongs to that the scene does not discuss. */
  conflicts: string[];
}

const GENERIC_TOKENS = new Set([
  'icon', 'icons', 'image', 'images', 'img', 'picture', 'photo', 'clipart',
  'vector', 'flat', 'line', 'outline', 'color', 'colour', 'solid', 'filled',
  'asset', 'assets', 'resource', 'resources', 'download', 'downloaded', 'auto',
  'background', 'backgrounds', 'backdrop', 'backdrops',
  'diagram', 'diagrams', 'illustration', 'illustrations', 'drawing', 'drawings',
  'chart', 'charts', 'graphic', 'graphics', 'simple', 'basic', 'labeled',
  'labelled', 'white', 'black', 'svg', 'png', 'jpg', 'jpeg', 'webp', 'public',
  'domain', 'commons', 'wikimedia',
]);

/**
 * Markers for a subject area. A candidate that carries a marker from a field
 * the scene never mentions is about something else, even when one word happens
 * to be shared. Keep these grouped by *meaning*, not by any single video topic.
 */
const SEMANTIC_FIELDS: Record<string, readonly string[]> = {
  space: [
    'space', 'spacecraft', 'spaceship', 'satellite', 'mars', 'moon', 'planet',
    'orbit', 'rocket', 'astronaut', 'nasa', 'lunar', 'galaxy', 'cosmos',
    'telescope', 'comet', 'asteroid', 'mission', 'rover',
  ],
  safety: [
    'safety', 'hierarchy', 'workplace', 'osha', 'hazard', 'hazards', 'risk',
    'regulation', 'regulations', 'compliance', 'management', 'manager',
  ],
  finance: [
    'finance', 'financial', 'profit', 'loss', 'revenue', 'cost', 'costs',
    'tax', 'investment', 'investor', 'stock', 'market', 'business', 'economy',
    'accounting', 'invoice', 'budget',
  ],
  military: [
    'military', 'army', 'navy', 'weapon', 'weapons', 'soldier', 'combat',
    'war', 'battle', 'tank', 'missile',
  ],
  religion: [
    'religion', 'religious', 'church', 'temple', 'mosque', 'bible', 'quran',
    'god', 'prayer', 'worship',
  ],
  sports: [
    'sport', 'sports', 'football', 'soccer', 'basketball', 'tennis', 'athlete',
    'olympic', 'stadium', 'team',
  ],
  food: [
    'food', 'recipe', 'cooking', 'kitchen', 'meal', 'restaurant', 'dessert',
    'nutrition', 'diet', 'calorie', 'calories',
  ],
  transport: [
    'car', 'cars', 'truck', 'bus', 'train', 'aircraft', 'airplane', 'ship',
    'traffic', 'highway', 'engine',
  ],
  computing: [
    'computer', 'software', 'hardware', 'code', 'coding', 'programming',
    'server', 'database', 'internet', 'network', 'algorithm', 'chip',
    'microsoft', 'tablet', 'laptop', 'keyboard', 'touchscreen', 'smartphone',
  ],
  geometry: [
    'geometry', 'geometric', 'shape', 'shapes', 'cube', 'cubes', 'pyramid',
    'pyramids', 'sphere', 'spheres', 'cone', 'cones', 'cylinder', 'cylinders',
    'triangle', 'triangles', 'square', 'squares', 'rectangle', 'rectangles',
    'polygon', 'polygons', 'angle', 'angles', 'vertex', 'vertices', 'edge',
    'edges', 'face', 'faces', 'volume', 'area',
  ],
  biology: [
    'biology', 'biological', 'cell', 'cells', 'dna', 'gene', 'genes', 'organ',
    'organs', 'species', 'organism', 'anatomy', 'medical', 'medicine', 'patient',
    'plant', 'plants', 'botany', 'leaf', 'leaves', 'photosynthesis', 'chlorophyll',
    'seed', 'seeds', 'root', 'roots', 'stem', 'stems', 'flower', 'flowers',
    'tree', 'trees', 'ecosystem', 'ecosystems', 'habitat', 'habitats',
    'blood', 'heart', 'brain', 'lung', 'lungs', 'muscle', 'muscles', 'nerve',
    'nerves', 'pulse', 'artery', 'arteries', 'vein', 'veins',
  ],
  // Anatomy/clinical photographs. A placenta or a surgical specimen is never
  // artwork for a geometry tile, even if a file name happens to say "side".
  anatomy: [
    'placenta', 'placental', 'fetus', 'foetus', 'embryo', 'womb', 'uterus',
    'childbirth', 'newborn', 'infant', 'baby', 'babies', 'surgery', 'surgical',
    'hospital', 'clinic', 'clinical', 'doctor', 'nurse', 'specimen', 'dissection',
    'anatomical', 'cadaver', 'pregnancy', 'pregnant',
  ],
  // Built environment: railway lines, retaining walls and street furniture.
  infrastructure: [
    'railway', 'railways', 'rail', 'rails', 'retaining', 'geograph', 'bridge',
    'bridges', 'road', 'roads', 'highway', 'motorway', 'pavement', 'fence',
    'fences', 'platform', 'station', 'construction', 'scaffold', 'scaffolding',
  ],
  aviation: [
    'convair', 'aviation', 'aircraft', 'airplane', 'aeroplane', 'airline',
    'airforce', 'flight', 'pilot', 'cockpit', 'hangar', 'airfield',
  ],
  chemistry: [
    'chemistry', 'chemical', 'molecule', 'molecules', 'atom', 'atoms', 'acid',
    'reaction', 'laboratory', 'beaker', 'compound', 'oxygen', 'carbon', 'dioxide',
    'hydrogen', 'nitrogen',
  ],
  geography: [
    'map', 'maps', 'country', 'countries', 'continent', 'continents', 'ocean',
    'river', 'mountain', 'climate', 'geography', 'region', 'atmosphere', 'earth',
    'weather', 'soil', 'landscape', 'terrain',
  ],
  // A human face, not the flat surface of a solid. Emoji sets are searched
  // first and their "grinning face" otherwise matches a geometry tile called
  // "Face" on the shared word alone.
  emotion: [
    'grinning', 'smile', 'smiley', 'smiling', 'laughing', 'wink', 'winking',
    'tongue', 'smirk', 'blushing', 'pensive', 'confounded', 'scowling',
    'unamused', 'facepalm', 'kissing', 'expressionless', 'frowning', 'weary',
  ],
};

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 1);
}

function wordVariants(token: string): string[] {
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

function hasToken(tokens: Set<string>, token: string): boolean {
  return wordVariants(token).some((variant) => tokens.has(variant));
}

/** Identity of a candidate: the words that say what the file is about. */
function candidateIdentity(match: MatchedAsset): Set<string> {
  return new Set([...match.tokens.flatMap(tokenize), ...tokenize(match.id)]);
}

/**
 * Fields the candidate names that the scene's own vocabulary never mentions.
 * A scene that talks about space keeps its satellite pictures; a geometry scene
 * does not inherit a spacecraft just because the file name contains "cube".
 *
 * A conflict requires positive evidence of a *different* field in the scene. If
 * the scene names no subject at all, a mismatch is a guess, not a contradiction:
 * the shared-term and generic-file rules (and the optional judge) still apply.
 * This keeps a plant-cell diagram in a photosynthesis scene from being rejected
 * merely because the scene uses words outside the marker list.
 */
function detectFields(tokens: Set<string>): Set<string> {
  const fields = new Set<string>();
  for (const [field, markers] of Object.entries(SEMANTIC_FIELDS)) {
    if (markers.some((word) => hasToken(tokens, word))) fields.add(field);
  }
  return fields;
}

function conflictingFields(
  identity: Set<string>,
  sceneTokens: Set<string>,
): string[] {
  const sceneFields = detectFields(sceneTokens);
  if (sceneFields.size === 0) return [];

  const identityFields = detectFields(identity);
  return [...identityFields].filter((field) => !sceneFields.has(field));
}

export function verifyAssetMatch(
  match: MatchedAsset,
  keyTerms: string[],
  /** Label and narration written around the candidate, for field detection. */
  sceneText = '',
): AssetVerdict {
  const keyTokens = new Set(keyTerms.flatMap(tokenize));
  const sceneTokens = new Set([...keyTokens, ...tokenize(sceneText)]);
  const assetTokens = candidateIdentity(match);

  const path = match.id.toLowerCase();
  if (path.includes('/background') || path.startsWith('background') || path.includes('backdrop')) {
    return {
      accepted: false,
      reason: 'Backdrop images cannot be used as scene artwork.',
      matchedTerms: [],
      conflicts: [],
    };
  }

  if (keyTokens.size === 0) {
    // Older storyboards may have no analysis key terms. A hand-placed library
    // asset that matched its icon/label can still be used; a downloaded file
    // cannot be justified without a concept to verify it against.
    if (match.id.startsWith('auto/')) {
      return {
        accepted: false,
        reason: 'Downloaded asset cannot be verified without scene key terms.',
        matchedTerms: [],
        conflicts: [],
      };
    }
    return {
      accepted: true,
      reason: 'No scene key terms; library asset accepted on icon/label match.',
      matchedTerms: [],
      conflicts: [],
    };
  }

  const matchedTerms = [...keyTokens].filter((token) => hasToken(assetTokens, token));
  if (matchedTerms.length === 0) {
    return {
      accepted: false,
      reason: `Asset tokens (${[...assetTokens].slice(0, 8).join(', ')}) do not name any key term (${[...keyTokens].join(', ')}).`,
      matchedTerms: [],
      conflicts: [],
    };
  }

  // A downloaded file that only carries generic pack words is not evidence that
  // it depicts the concept.
  const specific = [...assetTokens].filter((token) => !GENERIC_TOKENS.has(token));
  if (match.id.startsWith('auto/') && specific.length === 0) {
    return {
      accepted: false,
      reason: 'Downloaded file has no concept-specific tokens.',
      matchedTerms,
      conflicts: [],
    };
  }

  // A candidate from a different subject area is about a different thing. This
  // is what stops a mission/spacecraft photo from illustrating a shape, or a
  // workplace-safety chart from illustrating a geometric solid.
  const conflicts = conflictingFields(assetTokens, sceneTokens);
  if (conflicts.length > 0) {
    const shared = matchedTerms.join(', ');
    return {
      accepted: false,
      reason:
        `Names the shared term(s) ${shared}, but its identity belongs to ` +
        `${conflicts.join(', ')} — a field this scene does not discuss.`,
      matchedTerms,
      conflicts,
    };
  }

  // A photograph is only usable when it names the lesson's own subject area.
  // Icons and diagrams are exempt: their names are authored for the concept,
  // while a stock photo can share one word and show something unrelated.
  if (match.id.startsWith('auto/') && /\.(jpe?g|webp)$/i.test(match.id)) {
    const academic = ['geometry', 'chemistry', 'biology', 'anatomy', 'space', 'computing'];
    const required = [...detectFields(sceneTokens)].filter((field) => academic.includes(field));
    if (
      required.length > 0
      && !required.some((field) => SEMANTIC_FIELDS[field]?.some((word) => hasToken(assetTokens, word)))
    ) {
      return {
        accepted: false,
        reason:
          `Photo names none of the scene's subject terms (${required.join(', ')}) — ` +
          'likely an unrelated stock image.',
        matchedTerms,
        conflicts: [],
      };
    }
  }

  return {
    accepted: true,
    reason: `Matches scene term(s): ${matchedTerms.join(', ')}`,
    matchedTerms,
    conflicts: [],
  };
}

/**
 * Whether the deterministic verdict can stand without a semantic judge.
 *
 * A rejection is always confident: the rules only reject for a concrete reason
 * (backdrop, no scene term, generic-only file, or a conflicting subject field).
 * An acceptance is confident when it matches at least two scene terms, or when
 * the candidate names nothing except scene words. One shared word plus extra
 * unexplained nouns ("heart anatomy chart", "leaf collection photo") is the
 * ambiguous case worth asking the local model about.
 */
export function isConfidentVerdict(
  verdict: AssetVerdict,
  match: MatchedAsset,
  keyTerms: string[],
): boolean {
  if (!verdict.accepted) return true;
  if (verdict.matchedTerms.length >= 2) return true;

  const sceneTokens = new Set(keyTerms.flatMap(tokenize));
  const extras = match.tokens
    .flatMap(tokenize)
    .filter((token) => token.length > 2)
    .filter((token) => !GENERIC_TOKENS.has(token))
    .filter((token) => !hasToken(sceneTokens, token));

  return extras.length === 0;
}
