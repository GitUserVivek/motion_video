import {
  ANIMATION_THEMES,
  BACKGROUND_PATTERNS,
  BACKGROUND_ROOT_COMPONENT,
  END_SCREEN_COMPONENT,
  INSTRUCTOR_IDS,
  PALETTE_IDS,
  SUBTITLE_COMPONENT,
  type ComponentName,
  type VisualPattern,
} from '@edumotion/shared';

/**
 * The component contract registry: what stage 4 is allowed to emit.
 *
 * The prompt and the renderer used to disagree about props: the prompt said
 * "use respectful props", the renderer silently coerced or dropped whatever it
 * did not recognise, and the only feedback was a rendered video that was missing
 * an element. Every entry here is the contract both sides enforce — the stage
 * validates against it *before* the reply reaches the storyboard, and the
 * renderer's `sanitizeProps` remains the last line of defence.
 *
 * `COMPONENT_CONTRACTS` is typed `Record<ComponentName, …>`, so adding a
 * component to `ComponentNameSchema` without a contract fails the typecheck;
 * `storyboard.components.test.ts` additionally checks it against the renderer's
 * `COMPONENT_MAP`.
 */

export type PropKind = 'string' | 'number' | 'boolean' | 'array' | 'object';

export interface PropRule {
  kind: PropKind;
  /** Missing required props make the child unusable; they are sent back for repair. */
  required?: boolean;
  /** Allowed values for an enum-like prop. */
  values?: readonly string[];
  min?: number;
  max?: number;
  /**
   * Value used when the model omits the prop or sends something unusable. A
   * rule without a fallback is dropped instead of guessed at.
   */
  fallback?: string | number | boolean;
  /** Arrays: how many items the renderer keeps. */
  maxItems?: number;
  /** Arrays of objects: keys each kept item must carry (string values). */
  itemKeys?: readonly string[];
  /** Objects: keys kept from the model's value. */
  keys?: readonly string[];
  /** One short clause for the prompt. */
  note?: string;
}

export type ComponentRole = 'root' | 'ending' | 'visual' | 'overlay' | 'backend-only';

export interface ComponentContract {
  name: ComponentName;
  role: ComponentRole;
  /** One sentence the model reads; says when to pick this component. */
  summary: string;
  /** Patterns this component is the natural composition for. */
  patterns: readonly VisualPattern[];
  props: Record<string, PropRule>;
  /** Children the root may carry. Leaf components allow none. */
  maxChildren?: number;
  /** Why this component is never taken from the model. */
  modelForbidden?: string;
}

const ALIGNMENTS = ['left', 'center', 'right'] as const;
const OBJECT_TYPES = [
  'book', 'apple', 'globe', 'atom', 'lightbulb', 'calculator', 'pencil', 'star',
  'leaf', 'plant', 'sun', 'water', 'cloud', 'rocket', 'heart', 'cell', 'microscope',
  'cube', 'pyramid', 'square', 'edge', 'vertex',
] as const;
const OBJECT_ANIMATIONS = ['fadeIn', 'bounce', 'none'] as const;
const CHARACTER_STATES = ['idle', 'wave', 'point', 'thinking'] as const;
const OBJECT_LAYOUTS = ['row', 'grid', 'circle'] as const;

export const COMPONENT_CONTRACTS: Record<ComponentName, ComponentContract> = {
  AnimatedText: {
    name: 'AnimatedText',
    role: 'visual',
    summary:
      'A short line of on-screen text that animates in. Use it for a label, a key word or a one-line takeaway — not for the narration.',
    patterns: [],
    props: {
      text: { kind: 'string', required: true, note: 'at most 12 words' },
      fontSize: { kind: 'number', min: 12, max: 220, fallback: 60 },
      animationDuration: { kind: 'number', min: 1, max: 120, fallback: 20 },
      textAlign: { kind: 'string', values: ALIGNMENTS, fallback: 'center' },
      lineHeight: { kind: 'number', min: 0.8, max: 2.2, fallback: 1.3 },
    },
  },

  AnimatedNumber: {
    name: 'AnimatedNumber',
    role: 'visual',
    summary:
      'One number counting up on screen. Use it when a single quantity is the point of the scene.',
    patterns: ['number'],
    props: {
      target: { kind: 'number', required: true, note: 'a number the narration states' },
      duration: { kind: 'number', min: 1, max: 600, fallback: 60 },
      fontSize: { kind: 'number', min: 20, max: 420, fallback: 120 },
      prefix: { kind: 'string', fallback: '' },
      suffix: { kind: 'string', fallback: '' },
    },
  },

  NumberCounter: {
    name: 'NumberCounter',
    role: 'visual',
    summary:
      'A compact counter for a statistic. Use AnimatedNumber instead when the number is the whole frame.',
    patterns: ['number'],
    props: {
      target: { kind: 'number', required: true },
      suffix: { kind: 'string' },
      label: { kind: 'string' },
    },
  },

  Character: {
    name: 'Character',
    role: 'visual',
    summary: 'A generic illustrated character. Use it only when the narration names a person acting.',
    patterns: [],
    props: {
      state: { kind: 'string', values: CHARACTER_STATES, fallback: 'idle' },
      size: { kind: 'number', min: 60, max: 700, fallback: 200 },
      flipX: { kind: 'boolean', fallback: false },
    },
  },

  Teacher: {
    name: 'Teacher',
    role: 'visual',
    summary: 'The presenter. Use it sparingly for a greeting or a direct question to the viewer.',
    patterns: [],
    props: {
      state: { kind: 'string', values: CHARACTER_STATES, fallback: 'idle' },
      size: { kind: 'number', min: 60, max: 400, fallback: 105 },
      flipX: { kind: 'boolean', fallback: false },
      appearance: { kind: 'string', values: INSTRUCTOR_IDS, note: 'only an id from the saved profiles' },
    },
  },

  EducationalObject: {
    name: 'EducationalObject',
    role: 'visual',
    summary:
      'A single built-in glyph (book, cube, atom, globe…). Use it to show one concrete object the narration names.',
    patterns: ['diagram'],
    props: {
      type: { kind: 'string', values: OBJECT_TYPES, fallback: 'book' },
      size: { kind: 'number', min: 40, max: 700, fallback: 100 },
      animation: { kind: 'string', values: OBJECT_ANIMATIONS, fallback: 'bounce' },
      label: { kind: 'string' },
    },
  },

  ObjectGroup: {
    name: 'ObjectGroup',
    role: 'visual',
    summary: 'Several built-in glyphs laid out together. Use it when the narration lists objects of one kind.',
    patterns: ['diagram'],
    props: {
      items: {
        kind: 'array',
        required: true,
        maxItems: 6,
        itemKeys: ['type', 'label'],
        note: 'each item needs type (a glyph id) and label',
      },
      layout: { kind: 'string', values: OBJECT_LAYOUTS, fallback: 'row' },
      spacing: { kind: 'number', min: 30, max: 600, fallback: 120 },
    },
  },

  ConceptDiagram: {
    name: 'ConceptDiagram',
    role: 'visual',
    summary:
      'Labelled glyphs arranged as a diagram. Use it to show how the parts of one idea relate (parts of a whole, a cycle).',
    patterns: ['diagram'],
    props: {
      items: { kind: 'array', required: true, maxItems: 5, itemKeys: ['icon', 'label'] },
      layout: { kind: 'string', values: ['row', 'grid'], fallback: 'row' },
      iconSize: { kind: 'number', min: 40, max: 320, fallback: 140 },
      title: { kind: 'string' },
      accent: { kind: 'string' },
    },
  },

  AnimatedDiagram: {
    name: 'AnimatedDiagram',
    role: 'visual',
    summary:
      'Glyphs placed at coordinates, optionally with one equation. Use it for a labelled figure or a formula the narration reads out.',
    patterns: ['diagram'],
    props: {
      items: { kind: 'array', maxItems: 5, itemKeys: ['icon', 'label'] },
      equation: { kind: 'string', note: 'only a formula the narration states' },
    },
  },

  SplitScreenComparison: {
    name: 'SplitScreenComparison',
    role: 'visual',
    summary:
      'Two sides shown against each other with a divider. Use it when the narration contrasts exactly two things.',
    patterns: ['comparison'],
    props: {
      left: { kind: 'object', required: true, keys: ['content', 'label'] },
      right: { kind: 'object', required: true, keys: ['content', 'label'] },
      comparisonLabel: { kind: 'string', fallback: 'vs' },
    },
  },

  ComparisonChart: {
    name: 'ComparisonChart',
    role: 'visual',
    summary:
      'A small bar chart of 2–4 labelled values. Use it when the narration compares measurable amounts.',
    patterns: ['comparison'],
    props: {
      bars: {
        kind: 'array',
        required: true,
        maxItems: 4,
        itemKeys: ['label', 'value'],
        note: 'values must be numbers the narration states',
      },
      title: { kind: 'string' },
      accent: { kind: 'string' },
    },
  },

  ProcessFlow: {
    name: 'ProcessFlow',
    role: 'visual',
    summary:
      'Ordered steps connected as a flow. Use it when the narration walks through a sequence of steps.',
    patterns: ['process-flow'],
    props: {
      steps: {
        kind: 'array',
        required: true,
        maxItems: 5,
        itemKeys: ['label'],
        note: '2–5 short step labels in narration order',
      },
      direction: { kind: 'string', values: ['horizontal', 'vertical'] },
      stepSpacing: { kind: 'number', min: 20, max: 180 },
    },
  },

  Timeline: {
    name: 'Timeline',
    role: 'visual',
    summary:
      'Dated events along a line. Use it when the narration follows dates, periods or history.',
    patterns: ['timeline'],
    props: {
      events: {
        kind: 'array',
        required: true,
        maxItems: 5,
        itemKeys: ['title'],
        note: 'each event needs title and, when known, date',
      },
    },
  },

  AnnotatedCallout: {
    name: 'AnnotatedCallout',
    role: 'visual',
    summary:
      'Pointers labelling parts of one subject. Use it when the narration points at a part of a thing.',
    patterns: ['callout'],
    props: {
      points: {
        kind: 'array',
        maxItems: 3,
        itemKeys: ['label'],
        note: 'x/y are percentages 2–98',
      },
      subject: { kind: 'string', values: OBJECT_TYPES, fallback: 'book' },
      accent: { kind: 'string' },
    },
  },

  Callout: {
    name: 'Callout',
    role: 'overlay',
    summary: 'A short note placed at a point on the frame. Use it to emphasise one detail.',
    patterns: ['callout'],
    props: {
      text: { kind: 'string', required: true, note: 'at most 10 words' },
      target: { kind: 'object', keys: ['x', 'y'], note: 'percentages 0–100' },
    },
  },

  QuestionCard: {
    name: 'QuestionCard',
    role: 'visual',
    summary: 'A question put to the viewer, with optional options. Use it only when the narration asks one.',
    patterns: ['question'],
    props: {
      question: { kind: 'string', required: true, note: 'a question the narration asks' },
      options: { kind: 'array', maxItems: 4 },
      answer: { kind: 'string' },
      revealAnswer: { kind: 'boolean', fallback: false },
    },
  },

  SummaryScene: {
    name: 'SummaryScene',
    role: 'visual',
    summary: 'A recap card with up to five points. Use it for the last content scene, not the ending.',
    patterns: ['summary'],
    props: {
      points: { kind: 'array', required: true, maxItems: 5, note: '2–5 short lines from what was shown' },
      title: { kind: 'string', fallback: 'In short' },
      badgeText: { kind: 'string', fallback: 'Recap' },
      accent: { kind: 'string' },
    },
  },

  SpeechBubble: {
    name: 'SpeechBubble',
    role: 'overlay',
    summary: 'One spoken line in a bubble. Use it for a quoted thought or a voice, not for narration text.',
    patterns: [],
    props: {
      text: { kind: 'string', required: true, note: 'at most 25 words' },
      speaker: { kind: 'string' },
      tail: { kind: 'string', values: ['left', 'right', 'none'], fallback: 'left' },
      variant: { kind: 'string', values: ['statement', 'question', 'thought'], fallback: 'statement' },
      width: { kind: 'number', min: 240, max: 1400, fallback: 820 },
      fontSize: { kind: 'number', min: 16, max: 90, fallback: 34 },
      accent: { kind: 'string' },
    },
  },

  KineticTypography: {
    name: 'KineticTypography',
    role: 'visual',
    summary: 'Large moving words. Use it for a hook word or a short phrase, never a full sentence.',
    patterns: [],
    props: {
      text: { kind: 'string', note: 'the phrase, when words is empty' },
      words: { kind: 'array', maxItems: 6 },
    },
  },

  ImageScene: {
    name: 'ImageScene',
    role: 'visual',
    summary:
      'A full-frame picture. The backend fills the image from the artwork library; emit it only when the scene is about one picture.',
    patterns: ['diagram'],
    props: {
      opacity: { kind: 'number', min: 0, max: 1, fallback: 1 },
    },
  },

  MultiplicationTable: {
    name: 'MultiplicationTable',
    role: 'visual',
    summary: 'A reveal-as-you-go times table. Use it only for a multiplication lesson.',
    patterns: ['diagram'],
    props: {
      multiplier: { kind: 'number', min: 1, max: 1000, fallback: 5 },
      rows: { kind: 'number', min: 1, max: 30, fallback: 10 },
      revealInterval: { kind: 'number', min: 1, max: 120, fallback: 6 },
      cellSize: { kind: 'number', min: 24, max: 260, fallback: 80 },
    },
  },

  Confetti: {
    name: 'Confetti',
    role: 'overlay',
    summary: 'A celebratory burst. Use it only for a genuine achievement the narration names.',
    patterns: [],
    props: {
      count: { kind: 'number', min: 0, max: 300, fallback: 40 },
      colors: { kind: 'array', maxItems: 6 },
    },
  },

  ProgressBar: {
    name: 'ProgressBar',
    role: 'overlay',
    summary: 'A thin progress bar. Use it only when the narration talks about progress through a process.',
    patterns: [],
    props: {
      height: { kind: 'number', min: 2, max: 80, fallback: 8 },
      showPercentage: { kind: 'boolean', fallback: false },
    },
  },

  BackgroundScene: {
    name: 'BackgroundScene',
    role: 'root',
    summary: 'The scene shell: background texture and palette. Every scene is rooted in one.',
    patterns: [],
    maxChildren: 3,
    props: {
      theme: { kind: 'string', values: ANIMATION_THEMES, fallback: 'educational' },
      pattern: { kind: 'string', values: BACKGROUND_PATTERNS, fallback: 'none' },
      palette: { kind: 'string', values: PALETTE_IDS },
      color: { kind: 'string' },
      gradient: { kind: 'string' },
    },
  },

  EndScreen: {
    name: 'EndScreen',
    role: 'ending',
    summary: 'The closing card. It replaces BackgroundScene as the root of the final scene.',
    patterns: [],
    props: {
      title: { kind: 'string' },
      subtitle: { kind: 'string' },
      logoText: { kind: 'string' },
      showConfetti: { kind: 'boolean', fallback: false },
    },
  },

  Subtitle: {
    name: 'Subtitle',
    role: 'backend-only',
    summary: 'Timed captions.',
    patterns: [],
    props: {},
    modelForbidden:
      'Subtitle children are injected by the backend from the subtitle track; a model-authored one would duplicate the captions.',
  },

  HighlightedRegion: {
    name: 'HighlightedRegion',
    role: 'backend-only',
    summary: 'A region highlighted around React children.',
    patterns: [],
    props: {},
    modelForbidden:
      'HighlightedRegion needs React children, which a JSON storyboard cannot provide; the renderer drops it.',
  },

  ObjectZoom: {
    name: 'ObjectZoom',
    role: 'backend-only',
    summary: 'A zoom around React children.',
    patterns: [],
    props: {},
    modelForbidden:
      'ObjectZoom needs React children, which a JSON storyboard cannot provide; the renderer drops it.',
  },
};

/** Root component a scene must use: the ending replaces the background shell. */
export function rootComponentFor(isLastScene: boolean): ComponentName {
  return isLastScene ? END_SCREEN_COMPONENT : BACKGROUND_ROOT_COMPONENT;
}

/** True for components stage 4 may emit (everything except the backend-owned ones). */
export function isModelComponent(name: string): name is ComponentName {
  return (
    Object.prototype.hasOwnProperty.call(COMPONENT_CONTRACTS, name) &&
    COMPONENT_CONTRACTS[name as ComponentName].role !== 'backend-only'
  );
}

export function componentContract(name: ComponentName): ComponentContract {
  return COMPONENT_CONTRACTS[name];
}

/**
 * Components offered for a recommended pattern, plus the general-purpose ones.
 * The list is deliberately short: a per-scene reply has a small token budget,
 * and a model choosing from eight contracts picks better than one choosing from
 * twenty-eight.
 */
const PATTERN_COMPONENTS: Record<VisualPattern, ComponentName[]> = {
  'process-flow': ['ProcessFlow'],
  comparison: ['SplitScreenComparison', 'ComparisonChart'],
  timeline: ['Timeline'],
  callout: ['AnnotatedCallout', 'Callout'],
  diagram: ['ConceptDiagram', 'AnimatedDiagram', 'EducationalObject'],
  number: ['AnimatedNumber', 'NumberCounter'],
  question: ['QuestionCard'],
  summary: ['SummaryScene'],
};

const GENERAL_COMPONENTS: ComponentName[] = [
  'AnimatedText',
  'KineticTypography',
  'SpeechBubble',
  'EducationalObject',
  'ImageScene',
];

export function candidateComponents(pattern: VisualPattern): ComponentName[] {
  const specific = PATTERN_COMPONENTS[pattern] ?? [];
  const seen = new Set<ComponentName>();
  const names: ComponentName[] = [];
  for (const name of [...specific, ...GENERAL_COMPONENTS]) {
    if (seen.has(name) || !isModelComponent(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
}

// ---------------------------------------------------------------------------
// Validation and coercion
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function asText(value: unknown): string | null {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

/** Coerce one prop against its rule. `undefined` means "drop this key". */
function coerceProp(rule: PropRule, raw: unknown): unknown | undefined {
  switch (rule.kind) {
    case 'string': {
      const text = asText(raw);
      const candidate = text === null ? undefined : text;
      if (rule.values) {
        if (candidate !== undefined && rule.values.includes(candidate)) return candidate;
        return rule.fallback;
      }
      if (candidate !== undefined && candidate !== '') return candidate;
      return rule.fallback;
    }
    case 'number': {
      const parsed = asNumber(raw);
      if (parsed === null) return rule.fallback;
      const min = rule.min ?? -1e9;
      const max = rule.max ?? 1e9;
      return Math.min(max, Math.max(min, parsed));
    }
    case 'boolean':
      return typeof raw === 'boolean' ? raw : rule.fallback;
    case 'array': {
      if (!Array.isArray(raw)) return rule.fallback;
      const kept: unknown[] = [];
      const firstKey = rule.itemKeys?.[0];
      for (const item of raw) {
        if (rule.itemKeys) {
          // The renderer accepts a bare string where an item object is expected
          // ("step 1" → { label: "step 1" }); dropping it here would delete a
          // step the model did provide.
          if (typeof item === 'string' && firstKey) {
            const text = item.trim();
            if (text) kept.push({ [firstKey]: text });
            if (kept.length >= (rule.maxItems ?? 5)) break;
            continue;
          }
          if (!isRecord(item)) continue;
          const record: Record<string, unknown> = {};
          let usable = true;
          for (const key of rule.itemKeys) {
            const value = asText(item[key]);
            if (value === null || value === '') {
              // A missing non-first key (a date, a suffix) is fine; a missing
              // identifying key makes the item useless.
              if (key === rule.itemKeys[0]) usable = false;
              continue;
            }
            record[key] = value;
          }
          if (!usable) continue;
          for (const [key, value] of Object.entries(item)) {
            if (rule.itemKeys.includes(key)) continue;
            if (typeof value === 'string' || typeof value === 'number') record[key] = value;
          }
          kept.push(record);
        } else {
          const text = asText(item);
          if (text && text !== '') kept.push(text);
        }
        if (kept.length >= (rule.maxItems ?? 5)) break;
      }
      if (kept.length === 0) return rule.fallback;
      return kept;
    }
    case 'object': {
      if (!isRecord(raw)) return rule.fallback;
      const record: Record<string, unknown> = {};
      for (const key of rule.keys ?? Object.keys(raw)) {
        const value = raw[key];
        if (typeof value === 'string' && value.trim() !== '') record[key] = value.trim();
        else if (typeof value === 'number' && Number.isFinite(value)) record[key] = value;
        else if (typeof value === 'boolean') record[key] = value;
      }
      return Object.keys(record).length > 0 ? record : rule.fallback;
    }
    default:
      return undefined;
  }
}

export interface PropCheck {
  /** Coerced props, or null when a required prop could not be satisfied. */
  props: Record<string, unknown> | null;
  issues: string[];
}

/**
 * Validate and coerce one component's props against its contract.
 *
 * Deterministic by design: a value outside a range is clamped, an unknown prop
 * is dropped, and a missing required prop is reported so the stage can repair
 * only that component instead of regenerating the whole scene.
 */
export function checkComponentProps(component: ComponentName, raw: unknown): PropCheck {
  const contract = COMPONENT_CONTRACTS[component];
  const issues: string[] = [];
  const source = isRecord(raw) ? raw : {};
  const props: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(source)) {
    if (!Object.prototype.hasOwnProperty.call(contract.props, key)) {
      issues.push(`${component} has no prop "${key}"`);
    }
  }

  let satisfied = true;
  for (const [key, rule] of Object.entries(contract.props)) {
    const value = coerceProp(rule, source[key]);
    if (value === undefined || value === '') {
      if (rule.required) {
        satisfied = false;
        issues.push(`${component}.props.${key} is required`);
      }
      continue;
    }
    props[key] = value;
  }

  if (!satisfied) return { props: null, issues };
  return { props, issues };
}

export interface ChildCheck {
  component: ComponentName | null;
  props: Record<string, unknown>;
  issues: string[];
}

/**
 * Validate one scene child. Unknown names, root components and backend-owned
 * components are rejected by name, so the repair prompt can quote exactly what
 * was wrong without the invalid child ever reaching the storyboard.
 */
export function checkComponentChild(raw: unknown): ChildCheck {
  if (!isRecord(raw)) {
    return { component: null, props: {}, issues: ['child is not an object with a component'] };
  }

  const name = typeof raw['component'] === 'string' ? raw['component'] : '';
  if (!Object.prototype.hasOwnProperty.call(COMPONENT_CONTRACTS, name)) {
    return { component: null, props: {}, issues: [`unknown component "${name}"`] };
  }

  const component = name as ComponentName;
  const contract = COMPONENT_CONTRACTS[component];

  if (contract.role === 'backend-only') {
    return {
      component: null,
      props: {},
      issues: [contract.modelForbidden ?? `${component} is injected by the backend`],
    };
  }
  if (contract.role === 'root' || contract.role === 'ending') {
    return {
      component: null,
      props: {},
      issues: [`${component} cannot be a child; the backend owns the scene root`],
    };
  }

  const checked = checkComponentProps(component, raw['props']);
  if (!checked.props) {
    return { component: null, props: {}, issues: checked.issues };
  }
  return { component, props: checked.props, issues: checked.issues };
}

/** One contract rewritten as prompt lines: name, when to use it, allowed props. */
export function describeComponent(name: ComponentName): string[] {
  const contract = COMPONENT_CONTRACTS[name];
  const lines = [`- ${contract.name}: ${contract.summary}`];
  const props = Object.entries(contract.props).map(([key, rule]) => {
    const parts = [`${key}${rule.required ? ' (required)' : ''}: ${rule.kind}`];
    if (rule.values) parts.push(`one of ${rule.values.join('|')}`);
    if (rule.min !== undefined || rule.max !== undefined) {
      parts.push(`range ${rule.min ?? '…'}..${rule.max ?? '…'}`);
    }
    if (rule.maxItems !== undefined) parts.push(`max ${rule.maxItems} items`);
    if (rule.fallback !== undefined) parts.push(`default ${JSON.stringify(rule.fallback)}`);
    if (rule.note) parts.push(rule.note);
    return parts.join('; ');
  });
  if (props.length > 0) lines.push(`  props: ${props.join(' | ')}`);
  else lines.push('  props: none');
  return lines;
}

/** The contract excerpt stage 4 puts in its prompt. */
export function describeContracts(names: ComponentName[]): string {
  return names.flatMap((name) => describeComponent(name)).join('\n');
}

/** Component names the registry marks as backend-owned (never model output). */
export const BACKEND_ONLY_COMPONENTS: ComponentName[] = Object.values(COMPONENT_CONTRACTS)
  .filter((contract) => contract.role === 'backend-only')
  .map((contract) => contract.name);

/** Sanity check used by tests: Subtitle is the only caption component. */
export const CAPTION_COMPONENT = SUBTITLE_COMPONENT;
