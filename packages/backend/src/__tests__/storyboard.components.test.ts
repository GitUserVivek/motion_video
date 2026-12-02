import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BACKGROUND_ROOT_COMPONENT,
  ComponentNameSchema,
  END_SCREEN_COMPONENT,
  SCENE_CHILD_COMPONENTS,
  SUBTITLE_COMPONENT,
} from '@edumotion/shared';
import { llmService } from '../services/llm.service.js';
import {
  BACKEND_ONLY_COMPONENTS,
  COMPONENT_CONTRACTS,
  candidateComponents,
  checkComponentChild,
  checkComponentProps,
  describeContracts,
  rootComponentFor,
} from '../storyboard/contracts/component-contracts.js';
import { SceneComponentsSchema } from '../storyboard/stages/component-generation.schema.js';
import { runComponentGenerationStage } from '../storyboard/stages/component-generation.stage.js';
import type { SceneVisualDirection } from '../storyboard/stages/visual-direction.schema.js';

const rendererSource = readFileSync(
  new URL('../../../renderer/src/compositions/EduVideo.tsx', import.meta.url),
  'utf8',
);

/**
 * Components the renderer can actually mount, read from `COMPONENT_MAP` in
 * `EduVideo.tsx`. Importing the renderer here would pull React and Remotion into
 * the backend test run; parsing the map keeps the parity check dependency-free
 * and still fails if a name is added on one side only.
 */
function rendererComponentNames(): string[] {
  const start = rendererSource.indexOf('const COMPONENT_MAP');
  const body = rendererSource.slice(start).split('};')[0] ?? '';
  return [...body.matchAll(/^\s+([A-Za-z][A-Za-z0-9]*):/gm)]
    .map((match) => match[1] as string);
}

const direction: SceneVisualDirection = {
  visualBrief: 'Three numbered cards show buying, selling and counting the profit.',
  primaryVisual: 'three step cards',
  supportingVisual: 'rupee coins',
  keyTerms: ['cost price', 'selling price'],
  assetQueries: ['shop counter', 'rupee coins'],
  visualRelationships: ['buy before sell'],
  recommendedVisualPattern: 'process-flow',
  suggestedPalette: 'sunshine',
  backgroundPattern: 'grid',
  visualComplexity: 'low',
};

const scene = {
  purpose: 'process' as const,
  title: 'Buy, sell, compare',
  narration: 'The owner buys the goods, sells them, and compares the two prices.',
  objective: 'Order the three steps of a sale',
};

function reply(value: unknown): never {
  return {
    text: JSON.stringify(value),
    durationMs: 700,
    inputTokens: 900,
    outputTokens: 140,
    stopReason: 'eogToken',
  } as never;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('component contract registry', () => {
  it('covers exactly the components the schema declares', () => {
    expect(new Set(Object.keys(COMPONENT_CONTRACTS))).toEqual(
      new Set(ComponentNameSchema.options),
    );
    for (const [key, contract] of Object.entries(COMPONENT_CONTRACTS)) {
      expect(contract.name).toBe(key);
    }
  });

  it('matches the renderer COMPONENT_MAP, so nothing renders that is not planned', () => {
    const renderer = new Set(rendererComponentNames());
    expect(renderer.size).toBeGreaterThan(20);
    expect(renderer).toEqual(new Set(ComponentNameSchema.options));
  });

  it('keeps captions and React-children components out of model output', () => {
    expect(BACKEND_ONLY_COMPONENTS).toContain(SUBTITLE_COMPONENT);
    expect(COMPONENT_CONTRACTS.Subtitle.modelForbidden).toMatch(/backend/i);
    for (const name of BACKEND_ONLY_COMPONENTS) {
      expect(COMPONENT_CONTRACTS[name].role).toBe('backend-only');
      expect(candidateComponents('diagram')).not.toContain(name);
    }
  });

  it('offers only nestable components for a pattern', () => {
    const names = SCENE_CHILD_COMPONENTS;
    expect(names).not.toContain(SUBTITLE_COMPONENT);
    expect(names).not.toContain(BACKGROUND_ROOT_COMPONENT);
    expect(names).not.toContain(END_SCREEN_COMPONENT);

    const comparison = candidateComponents('comparison');
    expect(comparison).toContain('SplitScreenComparison');
    expect(comparison).toContain('AnimatedText');
    expect(comparison.length).toBeLessThanOrEqual(7);
    for (const name of comparison) {
      expect(names).toContain(name);
    }
  });

  it('chooses the root shell by scene position', () => {
    expect(rootComponentFor(false)).toBe(BACKGROUND_ROOT_COMPONENT);
    expect(rootComponentFor(true)).toBe(END_SCREEN_COMPONENT);
  });

  it('writes the contract excerpt the prompt uses', () => {
    const text = describeContracts(['AnimatedText', 'ProcessFlow']);
    expect(text).toContain('AnimatedText');
    expect(text).toContain('text (required)');
    expect(text).toContain('steps (required)');
    expect(text).toContain('default');
  });
});

describe('contract validation', () => {
  it('clamps numbers, drops unknown props and reports the required one', () => {
    const checked = checkComponentProps('AnimatedText', {
      text: '  Profit  ',
      fontSize: 900,
      bogus: 'nope',
    });

    // Optional props are filled with their contract default, so the rendered
    // props never depend on the renderer's own fallbacks.
    expect(checked.props).toMatchObject({
      text: 'Profit',
      fontSize: 220,
      textAlign: 'center',
    });
    expect(checked.issues.join(' ')).toMatch(/no prop "bogus"/);

    const missing = checkComponentProps('AnimatedText', { fontSize: 40 });
    expect(missing.props).toBeNull();
    expect(missing.issues.join(' ')).toMatch(/props\.text is required/);
  });

  it('keeps only the steps that carry a label', () => {
    const checked = checkComponentProps('ProcessFlow', {
      steps: ['Buy the goods', { label: 'Sell the goods' }, { label: '' }, 42],
    });

    expect(checked.props?.['steps']).toEqual([
      { label: 'Buy the goods' },
      { label: 'Sell the goods' },
    ]);
  });

  it('rejects backend-owned components, roots and unknown names as children', () => {
    expect(checkComponentChild({ component: 'Subtitle', props: {} }).component).toBeNull();
    expect(
      checkComponentChild({ component: BACKGROUND_ROOT_COMPONENT, props: {} }).issues.join(' '),
    ).toMatch(/cannot be a child/i);
    expect(
      checkComponentChild({ component: 'TurboChart', props: {} }).issues.join(' '),
    ).toMatch(/unknown component/i);
    expect(
      checkComponentChild({ component: 'AnimatedText', props: { text: 'Profit' } }).component,
    ).toBe('AnimatedText');
  });

  it('refuses a caption child at the schema level too', () => {
    const result = SceneComponentsSchema.safeParse({
      component: BACKGROUND_ROOT_COMPONENT,
      props: {},
      children: [{ component: SUBTITLE_COMPONENT, props: {} }],
    });
    expect(result.success).toBe(false);
  });
});

describe('runComponentGenerationStage', () => {
  const baseInput = {
    jobId: 'job-components-1',
    sceneId: 'scene-1',
    scene,
    direction,
    theme: 'playful',
    aspectRatio: '9:16',
    language: 'en',
    isLastScene: false,
  };

  it('returns a contract-valid composition and applies the job theme', async () => {
    vi.spyOn(llmService, 'chatWithMeta').mockResolvedValue(
      reply({
        component: BACKGROUND_ROOT_COMPONENT,
        props: { pattern: 'grid', theme: 'modern' },
        children: [
          { component: 'ProcessFlow', props: { steps: [{ label: 'Buy' }, { label: 'Sell' }] } },
        ],
      }),
    );

    const result = await runComponentGenerationStage(baseInput);

    expect(result.component).toBe(BACKGROUND_ROOT_COMPONENT);
    expect(result.props['theme']).toBe('playful');
    expect(result.children).toHaveLength(1);
    expect(result.children[0]?.component).toBe('ProcessFlow');
    expect(result.attempts).toBe(1);
    expect(result.repaired).toBe(false);
  });

  it('roots the final scene in EndScreen whatever the model proposed', async () => {
    vi.spyOn(llmService, 'chatWithMeta').mockResolvedValue(
      reply({
        component: BACKGROUND_ROOT_COMPONENT,
        props: {},
        children: [{ component: 'SummaryScene', props: { points: ['Profit', 'Loss'] } }],
      }),
    );

    const result = await runComponentGenerationStage({ ...baseInput, isLastScene: true });

    expect(result.component).toBe(END_SCREEN_COMPONENT);
    expect(result.repaired).toBe(true);
    expect(result.issues.join(' ')).toMatch(/replaced by EndScreen/);
  });

  it('drops one invalid child and keeps the rest of the scene', async () => {
    vi.spyOn(llmService, 'chatWithMeta').mockResolvedValue(
      reply({
        component: BACKGROUND_ROOT_COMPONENT,
        props: {},
        children: [
          { component: 'ProcessFlow', props: { steps: [{ label: 'Buy' }, { label: 'Sell' }] } },
          { component: 'TurboChart', props: {} },
        ],
      }),
    );

    const result = await runComponentGenerationStage(baseInput);

    expect(result.repaired).toBe(true);
    expect(result.children.map((child) => child.component)).toEqual(['ProcessFlow']);
    expect(result.issues.join(' ')).toMatch(/unknown component "TurboChart"/);
  });

  it('retries the scene when no child satisfies the contract', async () => {
    const spy = vi
      .spyOn(llmService, 'chatWithMeta')
      .mockResolvedValue(
        reply({
          component: BACKGROUND_ROOT_COMPONENT,
          props: {},
          children: [{ component: SUBTITLE_COMPONENT, props: {} }],
        }),
      );

    await expect(runComponentGenerationStage(baseInput)).rejects.toThrow(
      /failed after 3 attempt\(s\).*children\.0\.component/s,
    );

    // One generation plus the configured targeted repairs (default 2).
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it('stops before a scene when the job is cancelled', async () => {
    const spy = vi.spyOn(llmService, 'chatWithMeta').mockResolvedValue(reply({}));

    await expect(
      runComponentGenerationStage({ ...baseInput, isCancelled: () => true }),
    ).rejects.toThrow(/cancelled/i);

    expect(spy).not.toHaveBeenCalled();
  });
});
