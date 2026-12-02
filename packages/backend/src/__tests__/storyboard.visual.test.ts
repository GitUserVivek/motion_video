import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ContentAnalysis } from '@edumotion/shared';
import { llmService } from '../services/llm.service.js';
import { deriveContentAnalysis } from '../services/content.analysis.js';
import {
  collectSceneAssetQueries,
  isAbstractQuery,
  normalizeAssetQuery,
  normalizeAssetQueries,
} from '../storyboard/contracts/asset-query.rules.js';
import type { ContentOutline } from '../storyboard/stages/content-understanding.schema.js';
import {
  runVisualDirectionStage,
  runVisualDirectionStages,
} from '../storyboard/stages/visual-direction.stage.js';
import {
  STORYBOARD_FIXTURES,
  MEDIUM_FIXTURE,
} from './fixtures/storyboard.fixtures.js';

const outline: ContentOutline = {
  topic: 'Profit and loss',
  domain: 'business studies',
  audience: 'students',
  learningObjectives: ['Tell profit from loss'],
  concepts: [
    { name: 'profit', definition: 'revenue above costs' },
    { name: 'loss', definition: 'costs above revenue' },
  ],
  entities: [],
  processes: [],
  comparisons: [],
  examples: [],
  facts: [],
  historicalEvents: [],
  conclusion: 'Compare both numbers.',
  segments: [
    { index: 0, text: 'Profit and loss are the two results.', role: 'hook' },
    { index: 1, text: 'Profit means revenue is higher than costs.', role: 'explain' },
  ],
};

const scene = {
  purpose: 'compare' as const,
  title: 'Profit vs loss',
  narration: 'A profit means revenue is higher than the costs.',
  objective: 'Tell the two results apart',
  keyConcepts: ['profit', 'loss'],
};

function direction(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    visualBrief: 'Two labelled cards compare profit with loss.',
    primaryVisual: 'profit and loss cards',
    supportingVisual: 'rupee coins',
    keyTerms: ['profit', 'loss'],
    assetQueries: ['profit loss cards'],
    visualRelationships: ['profit above loss'],
    recommendedVisualPattern: 'comparison',
    suggestedPalette: 'sunshine',
    backgroundPattern: 'grid',
    visualComplexity: 'low',
    ...overrides,
  };
}

function reply(value: unknown): never {
  return {
    text: JSON.stringify(value),
    durationMs: 800,
    inputTokens: 600,
    outputTokens: 160,
    stopReason: 'eogToken',
  } as never;
}

function analysisWith(
  terms: Array<{ term: string; visualCandidates: string[] }>,
): ContentAnalysis {
  return {
    topic: 'cube geometry',
    domain: 'mathematics',
    subtopics: [],
    audience: 'students',
    learningObjectives: [],
    keyTerms: terms.map((term) => ({
      ...term,
      meaning: '',
      synonyms: [],
    })),
    claims: [],
    visualStyle: '',
    exampleIdeas: [],
    researchNeeded: false,
    researchNotes: [],
    sources: [],
    confidence: 0.9,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('asset query rules', () => {
  it('rejects narration fragments and abstract ideas', () => {
    expect(normalizeAssetQuery('touch sides')).toBe('');
    expect(normalizeAssetQuery('becomes pyramid')).toBe('');
    expect(normalizeAssetQuery('ever wondered')).toBe('');
    expect(isAbstractQuery('learning process')).toBe(true);
    expect(normalizeAssetQuery('the process of learning')).toBe('');
    expect(normalizeAssetQuery('concept')).toBe('');
  });

  it('strips narration modifiers down to the visible thing', () => {
    expect(normalizeAssetQuery('diagram of a cube')).toBe('cube');
    expect(normalizeAssetQuery('3D cube transforming')).toBe('cube');
    expect(normalizeAssetQueries(['cube', 'cube', 'diagram of a cube'])).toEqual(['cube']);
  });

  it('anchors a bare part word to the video subject', () => {
    expect(normalizeAssetQuery('faces', 'cube')).toBe('cube faces');
  });

  it('prefers analysis candidates when the model search is empty', () => {
    const analysis = analysisWith([
      { term: 'sales', visualCandidates: ['shop counter'] },
    ]);

    const queries = collectSceneAssetQueries(
      [{ sceneId: 'scene-1', keyTerms: ['sales'], assetQueries: [] }],
      analysis,
    );

    expect(queries.get('scene-1')?.[0]).toBe('shop counter');
  });

  it('gives every English fixture scene at least one distinct query', () => {
    for (const fixture of STORYBOARD_FIXTURES) {
      if (fixture.config.language !== 'en') continue;
      const analysis = deriveContentAnalysis({ script: fixture.script });
      const scenes = fixture.expected.terms.map((term, index) => ({
        sceneId: `scene-${index + 1}`,
        keyTerms: [term],
        assetQueries: [],
      }));

      const queries = collectSceneAssetQueries(scenes, analysis);
      for (const [sceneId, list] of queries) {
        expect(list.length, `${fixture.name} ${sceneId} has no query`).toBeGreaterThan(0);
      }

      const all = [...queries.values()].flat();
      expect(new Set(all).size).toBe(all.length);
    }
  });

  it('lets a later scene fall through when its first search was used', () => {
    const queries = collectSceneAssetQueries([
      { sceneId: 'scene-1', keyTerms: ['profit', 'loss'], assetQueries: ['profit loss cards'] },
      { sceneId: 'scene-2', keyTerms: ['cost price', 'revenue'], assetQueries: ['profit loss cards'] },
    ]);

    expect(queries.get('scene-1')).toEqual(['profit loss']);
    expect(queries.get('scene-2')).not.toContain('profit loss');
    expect(queries.get('scene-2')?.[0]).toBe('cost price');
  });
});

describe('runVisualDirectionStage', () => {
  it('cleans the model searches before they reach asset discovery', async () => {
    vi.spyOn(llmService, 'chatWithMeta').mockResolvedValue(
      reply(direction({ assetQueries: ['diagram of a cube', '3D cube transforming'] })),
    );

    const result = await runVisualDirectionStage({
      jobId: 'job-visual-1',
      sceneId: 'scene-1',
      scene,
      outline,
      analysis: null,
      theme: 'educational',
      language: 'en',
    });

    expect(result.direction.recommendedVisualPattern).toBe('comparison');
    expect(result.assetQueries).toEqual(['cube']);
    expect(result.attempts).toBe(1);
    expect(result.repaired).toBe(false);
  });

  it('repairs a reply with too few key terms instead of retrying', async () => {
    vi.spyOn(llmService, 'chatWithMeta').mockResolvedValue(
      reply(direction({ keyTerms: ['profit'], assetQueries: [] })),
    );

    const result = await runVisualDirectionStage({
      jobId: 'job-visual-2',
      sceneId: 'scene-1',
      scene,
      outline,
      analysis: null,
      theme: 'educational',
      language: 'en',
    });

    expect(result.repaired).toBe(true);
    expect(result.direction.keyTerms).toEqual(['profit', 'loss']);
    expect(result.assetQueries.length).toBeGreaterThan(0);
  });

  it('does not reuse a search across scenes, in scene order', async () => {
    vi.spyOn(llmService, 'chatWithMeta')
      .mockResolvedValueOnce(reply(direction({ assetQueries: ['profit loss cards'] })))
      .mockResolvedValueOnce(
        reply(direction({
          keyTerms: ['cost price', 'revenue'],
          assetQueries: ['profit loss cards'],
        })),
      );

    const results = await runVisualDirectionStages([
      {
        jobId: 'job-visual-3',
        sceneId: 'scene-1',
        scene,
        outline,
        theme: 'educational',
        language: 'en',
        analysis: null,
      },
      {
        jobId: 'job-visual-3',
        sceneId: 'scene-2',
        scene,
        outline,
        theme: 'educational',
        language: 'en',
        analysis: null,
      },
    ]);

    expect(results.map((result) => result.sceneId)).toEqual(['scene-1', 'scene-2']);
    expect(results[0]?.assetQueries).toEqual(['profit loss']);
    expect(results[1]?.assetQueries).not.toContain('profit loss');
    expect(results[1]?.assetQueries[0]).toBe('cost price');
  });

  it('stops before a scene when the job is cancelled', async () => {
    const spy = vi.spyOn(llmService, 'chatWithMeta').mockResolvedValue(reply(direction()));

    await expect(
      runVisualDirectionStages([
        {
          jobId: 'job-visual-4',
          sceneId: 'scene-1',
          scene,
          outline,
          theme: 'educational',
          language: 'en',
          analysis: null,
          isCancelled: () => true,
        },
      ]),
    ).rejects.toThrow(/cancelled/i);

    expect(spy).not.toHaveBeenCalled();
  });

  it('keeps the medium fixture searchable from its narration', () => {
    const analysis = deriveContentAnalysis({ script: MEDIUM_FIXTURE.script });
    expect(analysis.keyTerms.length).toBeGreaterThan(0);
  });
});
