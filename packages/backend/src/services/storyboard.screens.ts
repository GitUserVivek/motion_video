import {
  isEnglish,
  type ContentAnalysis,
  type SceneChild,
  type SceneInstruction,
  type StoryboardPlan,
} from '@edumotion/shared';

/**
 * Screen-level repair, applied after the model and the scene director.
 *
 * The storyboard can be structurally valid and still render slides that show
 * nothing but a background: an `AnnotatedCallout` planned without `points` and a
 * `SummaryScene` planned without `points` both render an empty fragment, and a
 * heading taken from `visualBrief` reads like a production note ("A dynamic 3D
 * model of a cube rotating") instead of naming the idea. Those are all
 * deterministic repairs, so they are made here rather than asked of the model
 * again:
 *
 *  - every teaching scene gets a heading that names its idea;
 *  - an empty callout is filled from the lesson's own vocabulary, or dropped;
 *  - an empty recap is filled from the analysis key terms;
 *  - the closing card gets the topic as its title and a complete sentence as its
 *    subtitle;
 *  - diagram tiles that name a part of a solid use the drawn geometry glyph
 *    instead of a loosely matched downloaded photo.
 */

export interface ScreenContext {
  analysis?: ContentAnalysis;
  script?: string;
  language?: string;
}

export interface ScreenRepairResult {
  storyboard: StoryboardPlan;
  fixes: string[];
}

type Term = { term: string; meaning: string };

/** Wording that describes the artwork rather than the idea it teaches. */
const VISUAL_NOTE =
  /\b(backgrounds?|patterns?|screen with|camera|rotat(?:e|es|ing)|glowing|model of|photo of|image of|illustration of|diagram of|palette|cropped|zoomed|close-?up)\b/i;
const PALETTE_NAME = /\b(violet|mint|teal|coral|indigo|sunshine|rose|sky)\b/i;

/** Slide labels that say nothing on their own, e.g. "Part" or "Simple parts". */
const FILLER_LABEL =
  /^(?:(?:a|an|the|simple|basic|main|key)\s+)*(?:part|parts|thing|things|stuff|item|items|step|steps|example|examples)$/i;

/** Titles that announce the slide instead of naming its content. */
const EMPTY_TITLE =
  /^(?:for example|example|in short|recap|summary|introduction|conclusion|let'?s|now|so|next|then|first|finally)\b/i;

/** Labels that describe a scene's role, not a title a viewer should read. */
const GENERIC_PURPOSES = new Set([
  'hook', 'recap', 'summary', 'ending', 'conclusion', 'intro', 'introduction',
  'process', 'data', 'example', 'define', 'definition', 'compare',
  'comparison', 'teaching', 'content', 'body', 'explain',
]);

const SMALL_WORDS = new Set([
  'a', 'an', 'and', 'as', 'at', 'but', 'by', 'for', 'from', 'in', 'of', 'on',
  'or', 'the', 'to', 'vs', 'with',
]);

const STOPWORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'so', 'because', 'if', 'then', 'than',
  'that', 'this', 'these', 'those', 'there', 'here', 'when', 'what', 'which',
  'who', 'how', 'why', 'where', 'is', 'are', 'was', 'were', 'be', 'been',
  'being', 'am', 'do', 'does', 'did', 'has', 'have', 'had', 'it', 'its', 'they',
  'them', 'their', 'you', 'your', 'we', 'our', 'i', 'my', 'me', 'he', 'she',
  'his', 'her', 'him', 'us', 'of', 'to', 'in', 'on', 'at', 'for', 'from',
  'with', 'by', 'as', 'about', 'into', 'over', 'under', 'up', 'down', 'out',
  'off', 'will', 'would', 'can', 'could', 'should', 'may', 'might', 'must',
  'not', 'no', 'yes', 'just', 'also', 'very', 'only', 'like', 'more', 'most',
  'some', 'any', 'all', 'each', 'every', 'one', 'two', 'let', 'lets', 'get',
  'gets', 'got', 'make', 'makes', 'made', 'see', 'say', 'says', 'said', 'know',
  'knows', 'think', 'thinks', 'mean', 'means', 'called', 'known', 'become',
  'becomes', 'turns', 'starts', 'start', 'uses', 'use', 'used', 'takes', 'take',
  'taking', 'away', 'first', 'next', 'finally', 'example', 'imagine', 'suppose',
  'now', 'still', 'even', 'another', 'thing', 'things', 'something',
  'everything', 'nothing', 'while', 'through', 'between', 'them', 'there',
]);

/**
 * Concept vocabulary that has its own drawn glyph in the renderer. A tile that
 * names one of these is drawn, not illustrated with a stock photo.
 */
const GLYPH_FOR_TERM: Record<string, string> = {
  face: 'square', faces: 'square', surface: 'square', surfaces: 'square',
  square: 'square', squares: 'square', side: 'square', sides: 'square',
  edge: 'edge', edges: 'edge', line: 'edge', lines: 'edge',
  vertex: 'vertex', vertices: 'vertex', corner: 'vertex', corners: 'vertex',
  point: 'vertex', points: 'vertex', tip: 'vertex', tips: 'vertex', apex: 'vertex',
  cube: 'cube', cubes: 'cube', box: 'cube', boxes: 'cube', block: 'cube', blocks: 'cube',
  pyramid: 'pyramid', pyramids: 'pyramid',
  shape: 'cube', shapes: 'cube', solid: 'cube', solids: 'cube',
};

/** Where a callout's dots sit on the subject, in % of the frame. */
const CALLOUT_SLOTS: ReadonlyArray<readonly [number, number]> = [
  [34, 40],
  [70, 38],
  [50, 64],
];

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function titleCaseWords(text: string): string {
  return text
    .split(/\s+/)
    .filter(Boolean)
    .map((word, index) =>
      index > 0 && SMALL_WORDS.has(word.toLowerCase())
        ? word.toLowerCase()
        : word.charAt(0).toUpperCase() + word.slice(1),
    )
    .join(' ');
}

/** "Faces, edges, and vertices in 3D shapes" → "Faces, Edges, and Vertices". */
function headline(topic?: string): string {
  const clean = normalize(topic ?? '');
  if (!clean) return '';
  const head = clean.split(/\s+(?:in|for|of|with|that)\s+/i)[0] ?? clean;
  const base = head.split(/\s+/).filter(Boolean).length >= 2 ? head : clean;
  return titleCaseWords(base.replace(/[.;:]+$/, ''));
}

/**
 * The first clause of a definition: "the line where two faces meet, like the
 * line where two walls connect" → "the line where two faces meet". A card that
 * cut the sentence at 58 characters used to end on "...like the line where two".
 */
function shortMeaning(text: string, max = 56): string {
  const clean = normalize(text);
  const firstClause = clean.split(/,\s*(?:like|such as|for example|e\.g\.)\b/i)[0] ?? clean;
  return clip(firstClause, max);
}

function clip(text: string, max: number): string {
  const clean = normalize(text);
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > max * 0.5 ? cut.slice(0, lastSpace) : cut).replace(/[,;:\-–—]+$/, '').trim();
}

function contentWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9%\- ]+/g, ' ')
    .split(/\s+/)
    .filter(
      (word) =>
        word.length > 2 && !STOPWORDS.has(word) && !/^[\d%.,-]+$/.test(word),
    );
}

/** The caption cues the scene is speaking. */
function cueTexts(scene: SceneInstruction): string[] {
  return (scene.children ?? [])
    .filter((child) => child.component === 'Subtitle')
    .flatMap((child) => {
      const entries = child.props['entries'];
      if (!Array.isArray(entries)) return [];
      return entries
        .map((entry) =>
          typeof entry === 'object' && entry !== null
            ? (entry as { text?: unknown }).text
            : undefined,
        )
        .filter((value): value is string => typeof value === 'string' && value.trim().length > 0);
    });
}

function sceneNarration(scene: SceneInstruction): string {
  return normalize(cueTexts(scene).join(' '));
}

function looksLikeVisualNote(text: string): boolean {
  return VISUAL_NOTE.test(text) || PALETTE_NAME.test(text);
}

/** Words without punctuation, so "together," matches "together". */
function bareWords(text: string): string[] {
  return normalize(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}%]+/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

/** A heading cut out of the caption, e.g. "Have you ever wondered how 3D shapes are". */
function isCaptionFragment(title: string, captions: string[]): boolean {
  const titleWords = bareWords(title);
  if (titleWords.length === 0) return true;
  return captions.some((caption) => {
    const captionWords = bareWords(caption);
    if (captionWords.length < titleWords.length) return false;
    return titleWords.every((word, index) => captionWords[index] === word);
  });
}

/** "Definition of Face" → "face", so a definition slide annotates one part. */
function purposeTerm(scene: SceneInstruction): string {
  const match = /\b(?:definition|define)\s+of\s+([a-z ]{3,24})$/i.exec(normalize(scene.purpose ?? ''));
  return match?.[1] ? normalize(match[1]).toLowerCase() : '';
}

function glyphFor(text: string): string | null {
  for (const word of contentWords(text)) {
    const glyph = GLYPH_FOR_TERM[word];
    if (glyph) return glyph;
  }
  return null;
}

function meaningOf(term: string, analysis?: ContentAnalysis): string {
  const key = term.trim().toLowerCase();
  const match = analysis?.keyTerms.find((entry) => entry.term.trim().toLowerCase() === key);
  return match?.meaning ?? '';
}

/** The lesson vocabulary this scene is actually about. */
function sceneTerms(scene: SceneInstruction, analysis?: ContentAnalysis): Term[] {
  const caption = sceneNarration(scene).toLowerCase();
  const picked: Term[] = [];
  const add = (term: string, meaning: string): void => {
    const clean = normalize(term);
    if (!clean) return;
    if (picked.some((entry) => entry.term.toLowerCase() === clean.toLowerCase())) return;
    picked.push({ term: clean, meaning: normalize(meaning) });
  };

  for (const term of scene.keyTerms ?? []) add(term, meaningOf(term, analysis));
  for (const keyTerm of analysis?.keyTerms ?? []) {
    if (!caption) continue;
    const needle = keyTerm.term.trim().toLowerCase();
    if (!needle) continue;
    if (caption.includes(needle)) add(keyTerm.term, keyTerm.meaning);
  }

  return picked.slice(0, 3);
}

function allTerms(analysis?: ContentAnalysis, limit = 4): Term[] {
  return (analysis?.keyTerms ?? [])
    .map((entry) => ({ term: normalize(entry.term), meaning: normalize(entry.meaning) }))
    .filter((entry) => entry.term.length > 0)
    .slice(0, limit);
}

/** A heading that names the idea, or '' when the scene cannot be named. */
function semanticHeading(
  scene: SceneInstruction,
  terms: Term[],
  analysis: ContentAnalysis | undefined,
): string {
  const purpose = normalize(scene.purpose ?? '');
  const lower = purpose.toLowerCase();

  if (/summary|recap|conclusion/.test(lower)) return 'In Short';

  // A planned purpose such as "Definition of Face" is the most specific name
  // the storyboard already carries, so it wins over any keyword guess.
  if (purpose && !GENERIC_PURPOSES.has(lower) && purpose.split(/\s+/).length <= 8) {
    return titleCaseWords(purpose);
  }

  if (terms.length >= 3) {
    const names = terms.slice(0, 3).map((entry) => capitalize(entry.term));
    return `${names[0]}, ${names[1]} and ${names[2]}`;
  }
  if (terms.length === 2) return `${capitalize(terms[0]!.term)} and ${capitalize(terms[1]!.term)}`;
  if (terms.length === 1) return capitalize(terms[0]!.term);

  return headline(analysis?.topic);
}

function repairHeading(
  children: SceneChild[],
  scene: SceneInstruction,
  index: number,
  total: number,
  english: boolean,
  terms: Term[],
  analysis: ContentAnalysis | undefined,
  fixes: string[],
): SceneChild[] {
  // The closing card owns its frame; a heading under it would stack two slides.
  if (index === total - 1) return children;

  // A recap card list carries its own badge and title, so a heading above it
  // just says "In short" twice.
  if (children.some((child) => child.component === 'SummaryScene')) {
    const without = children.filter((child) => child.component !== 'AnimatedText');
    if (without.length !== children.length) {
      fixes.push(`scene ${index + 1}: removed the heading above the recap card`);
    }
    return without;
  }

  const titleIndex = children.findIndex((child) => child.component === 'AnimatedText');
  const title = titleIndex >= 0 ? children[titleIndex] : undefined;
  const existing = typeof title?.props['text'] === 'string' ? normalize(title.props['text']) : '';
  const captions = cueTexts(scene);

  const usable =
    existing.length > 0 &&
    !looksLikeVisualNote(existing) &&
    !EMPTY_TITLE.test(existing) &&
    !isCaptionFragment(existing, captions);

  const heading = usable
    ? existing
    : english
      ? semanticHeading(scene, terms, analysis)
      : '';

  if (!heading) {
    if (titleIndex >= 0) {
      fixes.push(`scene ${index + 1}: removed a heading that described the artwork`);
      return children.filter((_, position) => position !== titleIndex);
    }
    return children;
  }

  if (titleIndex >= 0 && title) {
    if (existing === heading) return children;
    fixes.push(`scene ${index + 1}: heading "${clip(existing, 32)}" → "${heading}"`);
    const next = [...children];
    next[titleIndex] = { ...title, props: { ...title.props, text: heading, top: '10%' } };
    return next;
  }

  fixes.push(`scene ${index + 1}: added heading "${heading}"`);
  return [
    {
      component: 'AnimatedText',
      props: {
        text: heading,
        animation: 'words',
        fontSize: 58,
        fontWeight: 800,
        top: '10%',
        startFrame: 6,
      },
    },
    ...children,
  ];
}

/**
 * A callout with no points (or legacy content) draws nothing at all. Fill it
 * from the scene's own terms, which is exactly what the model was asked to
 * annotate, or drop it so the frame is not reserved for an invisible panel.
 */
function repairCallout(child: SceneChild, terms: Term[], scene: SceneInstruction): SceneChild | null {
  const props = child.props;
  const points = Array.isArray(props['points']) ? props['points'] : [];
  const legacy = typeof props['content'] === 'string' && props['content'].trim().length > 0;
  if (points.length > 0 || legacy) return child;
  if (terms.length === 0) return null;

  const focus = purposeTerm(scene);
  const focused = focus
    ? terms.filter((entry) => entry.term.toLowerCase().includes(focus))
    : [];
  const picked = (focused.length > 0 ? focused : terms).slice(0, 3);
  const nextPoints = picked.map((entry, position) => {
    const slot = CALLOUT_SLOTS[position] ?? CALLOUT_SLOTS[0]!;
    const meaning = entry.meaning ? shortMeaning(entry.meaning) : '';
    return {
      label: capitalize(entry.term),
      ...(meaning ? { detail: meaning } : {}),
      x: slot[0],
      y: slot[1],
    };
  });

  const subject = glyphFor(picked[0]!.term)
    ?? (typeof props['subject'] === 'string' ? props['subject'] : 'cube');

  return {
    ...child,
    props: {
      ...props,
      subject,
      points: nextPoints,
      startFrame: typeof props['startFrame'] === 'number' ? props['startFrame'] : 8,
    },
  };
}

/** An empty recap is a blank slide; fill it with the lesson's own definitions. */
function repairSummary(child: SceneChild, analysis: ContentAnalysis | undefined): SceneChild {
  const props = child.props;
  const points = Array.isArray(props['points']) ? props['points'] : [];
  const title = typeof props['title'] === 'string' ? normalize(props['title']) : '';
  const nextProps: Record<string, unknown> = { ...props };

  if (!title || looksLikeVisualNote(title)) nextProps['title'] = 'In short';

  if (points.length === 0) {
    const entries = allTerms(analysis);
    if (entries.length > 0) {
      nextProps['points'] = entries.map((entry) =>
        entry.meaning
          ? `${capitalize(entry.term)}: ${shortMeaning(entry.meaning, 48)}`
          : capitalize(entry.term),
      );
    }
  }

  return { ...child, props: nextProps };
}

/** Diagram tiles: draw the concept when the label names one. */
function repairTiles(
  child: SceneChild,
  key: 'items' | 'steps',
  iconKey: 'icon' | 'iconName',
): SceneChild {
  const raw = child.props[key];
  if (!Array.isArray(raw)) return child;

  let changed = false;
  const mapped = raw.map((entry) => {
    if (typeof entry !== 'object' || entry === null) return entry;
    const item = entry as Record<string, unknown>;
    const label = typeof item['label'] === 'string' ? item['label'] : '';
    const glyph = glyphFor(label);
    if (!glyph) return item;

    const next: Record<string, unknown> = { ...item, [iconKey]: glyph };
    // A drawn glyph beats a loosely matched stock photo; a user upload wins.
    if (next['imageSource'] !== 'user') {
      delete next['image'];
      delete next['imageAlt'];
    }
    if (JSON.stringify(next) !== JSON.stringify(item)) changed = true;
    return next;
  });

  const meaningful = mapped.filter((entry) => {
    if (typeof entry !== 'object' || entry === null) return false;
    const label = typeof (entry as Record<string, unknown>)['label'] === 'string'
      ? ((entry as Record<string, unknown>)['label'] as string)
      : '';
    return !FILLER_LABEL.test(normalize(label));
  });
  const items = meaningful.length > 0 ? meaningful : mapped;

  if (!changed && items.length === mapped.length) return child;
  return { ...child, props: { ...child.props, [key]: items } };
}

/** The last sentence that is actually finished. */
function lastCompleteSentence(text: string): string {
  const sentences = normalize(text)
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => /[.!?]$/.test(sentence));
  return sentences[sentences.length - 1] ?? '';
}

/**
 * Closing card copy: the topic as the title and a complete sentence as the
 * subtitle. The old copy cut the narration at nine words, so the card read
 * "In short: Understanding these parts helps in designing everything from
 * buildings" — a sentence that stops mid-thought.
 */
function repairEndScreen(
  child: SceneChild,
  scene: SceneInstruction,
  analysis: ContentAnalysis | undefined,
): SceneChild {
  const props = { ...child.props };
  const topic = normalize(analysis?.topic ?? '');
  const existingTitle = typeof props['title'] === 'string' ? normalize(props['title']) : '';
  const existingSubtitle = typeof props['subtitle'] === 'string' ? normalize(props['subtitle']) : '';
  const narration = sceneNarration(scene);

  const title = headline(topic);
  if (title) {
    props['title'] = title;
  } else if (!existingTitle || looksLikeVisualNote(existingTitle)) {
    props['title'] = 'Thanks for watching!';
  }

  const sentence = lastCompleteSentence(narration);
  if (sentence) {
    props['subtitle'] = sentence.length <= 72
      ? `In short: ${sentence.charAt(0).toLowerCase()}${sentence.slice(1)}`
      : sentence;
  } else if (topic) {
    props['subtitle'] = `In short: ${topic.charAt(0).toLowerCase()}${topic.slice(1)}.`;
  } else if (!existingSubtitle || looksLikeVisualNote(existingSubtitle)) {
    props['subtitle'] = 'Keep exploring with Anupam Classes';
  }

  return { ...child, props };
}

export function repairSceneScreens(
  plan: StoryboardPlan,
  context: ScreenContext = {},
): ScreenRepairResult {
  const fixes: string[] = [];
  const english = isEnglish(context.language);
  const total = plan.scenes.length;

  const scenes: SceneInstruction[] = plan.scenes.map((scene, index) => {
    const isLast = index === total - 1;
    const terms = sceneTerms(scene, context.analysis);
    let children = [...(scene.children ?? [])];

    children = repairHeading(
      children,
      scene,
      index,
      total,
      english,
      terms,
      context.analysis,
      fixes,
    );

    const recapScene = children.some((child) => child.component === 'SummaryScene');

    children = children.flatMap((child) => {
      // The instructor used to stand on top of the recap cards.
      if (recapScene && child.component === 'Teacher') {
        fixes.push(`scene ${index + 1}: moved the instructor off the recap cards`);
        return [];
      }

      if (child.component === 'AnnotatedCallout') {
        const fixed = repairCallout(child, terms, scene);
        if (!fixed) {
          fixes.push(`scene ${index + 1}: dropped an AnnotatedCallout with nothing to annotate`);
          return [];
        }
        if (fixed !== child) {
          fixes.push(`scene ${index + 1}: filled the annotated callout from the lesson vocabulary`);
        }
        return [fixed];
      }

      if (child.component === 'SummaryScene') {
        const fixed = repairSummary(child, context.analysis);
        if (fixed !== child) fixes.push(`scene ${index + 1}: filled the recap with the lesson's points`);
        return [fixed];
      }

      if (child.component === 'ConceptDiagram') {
        const fixed = repairTiles(child, 'items', 'icon');
        if (fixed !== child) fixes.push(`scene ${index + 1}: drew diagram tiles with their concept glyph`);
        return [fixed];
      }

      if (child.component === 'ProcessFlow') {
        const fixed = repairTiles(child, 'steps', 'iconName');
        if (fixed !== child) fixes.push(`scene ${index + 1}: drew process steps with their concept glyph`);
        return [fixed];
      }

      if (isLast && child.component === 'EndScreen' && english) {
        const fixed = repairEndScreen(child, scene, context.analysis);
        if (fixed !== child) fixes.push('set the closing card to the topic and a complete sentence');
        return [fixed];
      }

      return [child];
    });

    return { ...scene, children };
  });

  return { storyboard: { ...plan, scenes }, fixes };
}
