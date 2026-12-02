import type { VideoConfig } from '@edumotion/shared';

/**
 * Storyboard fixtures: the narration, video config and audio duration the
 * pipeline tests run against.
 *
 * These are the shapes the Kaggle worker produces for a real job (English
 * narration, 9:16, 30 fps). The scripts are deliberately short, because the
 * legacy single call had to fit content understanding, scene planning, visual
 * direction, component props, animation timing and exact frames into one reply.
 */

export interface StoryboardFixture {
  name: string;
  script: string;
  config: VideoConfig;
  /** Measured audio length from the TTS engine, in milliseconds. */
  audioDurationMs: number;
  /** What the narration is about, used by assertions. */
  expected: {
    /** Numbers the narration states; no visual may invent others. */
    facts: string[];
    /** Concrete nouns a visual could show. */
    terms: string[];
  };
}

const baseConfig: VideoConfig = {
  duration: 30,
  aspectRatio: '9:16',
  language: 'en',
  voice: 'en-US-female-1',
  animationTheme: 'educational',
  subtitles: true,
  backgroundMusic: false,
  fps: 30,
  width: 1080,
  height: 1920,
};

/** 10 s — three sentences, 300 frames: too short for four 60-frame scenes. */
export const SHORT_FIXTURE: StoryboardFixture = {
  name: 'profit-10s',
  script: [
    'Profit and loss are the two possible results of running a business.',
    'A profit means revenue is higher than the costs.',
    'A loss means the costs are higher than the revenue.',
  ].join('\n'),
  config: { ...baseConfig, duration: 10 },
  audioDurationMs: 10_000,
  expected: {
    facts: [],
    terms: ['profit', 'loss', 'revenue', 'costs', 'business'],
  },
};

/** 30 s — the default project length, 900 frames. */
export const MEDIUM_FIXTURE: StoryboardFixture = {
  name: 'profit-30s',
  script: [
    'Profit and loss are the two possible results of running a business.',
    'A profit means revenue is higher than costs.',
    'A loss means costs are higher than revenue.',
    'The owner adds up the costs, compares them with the revenue, and only then',
    'decides what to do next.',
  ].join('\n'),
  config: baseConfig,
  audioDurationMs: 30_000,
  expected: {
    facts: [],
    terms: ['profit', 'loss', 'revenue', 'costs', 'owner'],
  },
};

/** 60 s — longer narration, 1 800 frames, with real numbers to preserve. */
export const LONG_FIXTURE: StoryboardFixture = {
  name: 'profit-60s',
  script: [
    'Every shop owner has to answer one question: did the business make money?',
    'The cost price is what the owner paid for the goods, for example 80 rupees.',
    'The selling price is what the customer pays, for example 100 rupees.',
    'When the selling price is higher than the cost price, the difference is a profit.',
    'Here 100 minus 80 leaves 20 rupees of profit.',
    'When the goods sell for less than they cost, the difference is a loss.',
    'A shop that buys at 80 rupees and sells at 60 rupees loses 20 rupees.',
    'The owner compares both numbers before deciding what to do next.',
  ].join('\n'),
  config: { ...baseConfig, duration: 60 },
  audioDurationMs: 60_000,
  expected: {
    facts: ['80', '100', '20', '60'],
    terms: ['cost price', 'selling price', 'profit', 'loss', 'rupees'],
  },
};

/** A Marathi narration: the on-screen text must stay in Devanagari. */
export const MARATHI_FIXTURE: StoryboardFixture = {
  name: 'nishpatti-30s',
  script: [
    'नफा आणि तोटा हे व्यवसायाचे दोन संभाव्य निकाल आहेत.',
    'जेव्हा विक्री किंमत खरेदी किंमतीपेक्षा जास्त असते तेव्हा नफा होतो.',
    'जेव्हा खरेदी किंमत विक्री किंमतीपेक्षा जास्त असते तेव्हा तोटा होतो.',
  ].join('\n'),
  config: { ...baseConfig, language: 'mr' },
  audioDurationMs: 24_000,
  expected: {
    facts: [],
    terms: ['नफा', 'तोटा', 'किंमत'],
  },
};

export const STORYBOARD_FIXTURES: StoryboardFixture[] = [
  SHORT_FIXTURE,
  MEDIUM_FIXTURE,
  LONG_FIXTURE,
  MARATHI_FIXTURE,
];

/**
 * Baseline of the legacy single call, measured on the 30 s fixture with
 * `buildStoryboardPrompt(script, config, 30_000)`:
 *
 *   characters 13 132  |  words 1 746  |  ≈2 357 tokens
 *   system prompt 333 characters  |  num_predict 4 096  |  3 attempts
 *
 * The staged pipeline is compared against this in the Phase 11 measurements;
 * it is a recording of the old prompt, not a target.
 */
export const LEGACY_PROMPT_BASELINE = {
  fixture: MEDIUM_FIXTURE.name,
  characters: 13_132,
  words: 1_746,
  approximateTokens: 2_357,
  systemPromptCharacters: 333,
  numPredict: 4_096,
  attempts: 3,
} as const;
