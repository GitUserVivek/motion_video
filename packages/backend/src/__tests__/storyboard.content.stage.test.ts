import { afterEach, describe, expect, it, vi } from 'vitest';
import { llmService } from '../services/llm.service.js';
import {
  analysisFromOutline,
  runContentUnderstandingStage,
  splitNarrationSegments,
} from '../storyboard/stages/content-understanding.stage.js';
import { ContentOutlineSchema, type ContentOutline } from '../storyboard/stages/content-understanding.schema.js';

const script = [
  'Profit and loss are the two possible results of running a business.',
  'A profit means revenue is higher than costs.',
  'A loss means costs are higher than revenue.',
].join('\n');

function outline(overrides: Partial<ContentOutline> = {}): ContentOutline {
  return ContentOutlineSchema.parse({
    topic: 'Profit and loss',
    domain: 'business studies',
    audience: 'school students',
    learningObjectives: ['Tell profit apart from loss'],
    concepts: [
      { name: 'profit', definition: 'revenue is higher than costs' },
      { name: 'loss', definition: 'costs are higher than revenue' },
    ],
    entities: [{ name: 'revenue', kind: 'quantity' }],
    processes: [],
    comparisons: [],
    examples: [],
    facts: [],
    historicalEvents: [],
    conclusion: 'Compare revenue with costs to know which one you made.',
    segments: [
      { index: 0, text: script.split('\n')[0]!, role: 'hook' },
      { index: 1, text: script.split('\n')[1]!, role: 'explain' },
      { index: 2, text: script.split('\n')[2]!, role: 'explain' },
    ],
    ...overrides,
  });
}

function reply(value: unknown, tokens = { input: 900, output: 240 }): never {
  return {
    text: JSON.stringify(value),
    durationMs: 1200,
    inputTokens: tokens.input,
    outputTokens: tokens.output,
    stopReason: 'eogToken',
  } as never;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('splitNarrationSegments', () => {
  it('splits on sentence ends and keeps the narration text', () => {
    const segments = splitNarrationSegments(script);
    expect(segments).toHaveLength(3);
    expect(segments[1]).toBe('A profit means revenue is higher than costs.');
  });
});

describe('analysisFromOutline', () => {
  it('keeps only terms the narration actually says', () => {
    const analysis = analysisFromOutline(
      outline({
        concepts: [
          { name: 'profit', definition: 'extra money' },
          { name: 'opportunity cost', definition: 'not in this script' },
        ],
      }),
      script,
    );

    expect(analysis.keyTerms.map((term) => term.term)).toEqual(['profit', 'revenue']);
    expect(analysis.topic).toBe('Profit and loss');
  });

  it('marks a stated value as supported and never invents one', () => {
    const analysis = analysisFromOutline(
      outline({
        facts: [
          { text: 'The shop earned 20 rupees.', kind: 'number', value: '20' },
        ],
      }),
      `${script}\nThe shop earned 20 rupees.`,
    );

    expect(analysis.claims).toHaveLength(1);
    expect(analysis.claims[0]?.status).toBe('supported');
  });
});

describe('runContentUnderstandingStage', () => {
  it('drops a fact whose value is not in the narration', async () => {
    vi.spyOn(llmService, 'chatWithMeta').mockResolvedValue(
      reply(outline({
        facts: [{ text: 'Most shops fail within 50 months.', kind: 'statistic', value: '50' }],
      })),
    );

    const result = await runContentUnderstandingStage({
      jobId: 'job-1',
      script,
      language: 'en',
    });

    expect(result.outline.facts).toEqual([]);
    expect(result.analysis.claims).toEqual([]);
    expect(result.repaired).toBe(true);
  });

  it('rebuilds segments when the reply paraphrases the narration', async () => {
    vi.spyOn(llmService, 'chatWithMeta').mockResolvedValue(
      reply(outline({
        segments: [{ index: 0, text: 'A summary of the lesson.', role: 'hook' }],
      })),
    );

    const result = await runContentUnderstandingStage({
      jobId: 'job-2',
      script,
      language: 'en',
    });

    expect(result.outline.segments).toHaveLength(3);
    expect(result.outline.segments[0]?.text).toBe('Profit and loss are the two possible results of running a business.');
    expect(result.repaired).toBe(true);
  });

  it('feeds schema errors back and accepts the corrected reply', async () => {
    const chat = vi.spyOn(llmService, 'chatWithMeta');
    chat.mockResolvedValueOnce(reply({ topic: 'Profit and loss' }));
    chat.mockResolvedValueOnce(reply(outline()));

    const result = await runContentUnderstandingStage({
      jobId: 'job-3',
      script,
      language: 'en',
    });

    expect(chat).toHaveBeenCalledTimes(2);
    expect(result.attempts).toBe(2);
    expect(result.outline.topic).toBe('Profit and loss');

    const secondPrompts = chat.mock.calls[1]?.[0] as Array<{ content: string }>;
    expect(secondPrompts[1]?.content).toContain('did not match the required schema');
  });
});
