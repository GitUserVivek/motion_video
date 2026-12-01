import { describe, expect, it } from 'vitest';
import type { SceneInstruction } from '@edumotion/shared';
import {
  buildStoryboardRequirements,
  buildVisualRequirements,
  inferAssetTypes,
} from '../services/asset.engine/requirements.js';
import { buildStyleProfile } from '../services/asset.engine/style.js';

function scene(options: {
  id: string;
  caption: string;
  keyTerms: string[];
  brief?: string;
  component?: string;
}): SceneInstruction {
  const startFrame = 0;
  return {
    id: options.id,
    startFrame,
    endFrame: 120,
    component: 'ConceptDiagram',
    props: {},
    visualBrief: options.brief ?? options.caption.slice(0, 80),
    keyTerms: options.keyTerms,
    children: [
      {
        component: 'Subtitle',
        props: { entries: [{ text: options.caption, startFrame, endFrame: 120 }] },
      },
    ],
  } as SceneInstruction;
}

const subjects = [
  {
    name: 'the human heart',
    scene: scene({
      id: 'scene-1',
      caption: 'The right ventricle pumps blood to the lungs, and the left ventricle pumps it to the body.',
      keyTerms: ['heart', 'ventricle', 'blood'],
      brief: 'human heart pumping blood',
    }),
    style: buildStyleProfile({
      animationTheme: 'modern',
      analysis: { visualStyle: 'labelled scientific diagram', domain: 'biology' },
    }),
    expect: /heart|ventricle|blood/,
    type: 'scientific_diagram',
  },
  {
    name: 'ancient Egypt',
    scene: scene({
      id: 'scene-1',
      caption: 'Ancient Egypt built the pyramids along the Nile more than four thousand years ago.',
      keyTerms: ['ancient egypt', 'pyramid', 'nile'],
      brief: 'ancient Egypt pyramid along the Nile',
    }),
    style: buildStyleProfile({
      animationTheme: 'educational',
      analysis: { visualStyle: 'historical photograph and archival plate', domain: 'history' },
    }),
    expect: /egypt|pyramid|nile/,
    type: 'historical_photograph',
  },
  {
    name: 'artificial intelligence',
    scene: scene({
      id: 'scene-1',
      caption: 'A neural network learns patterns from training data and adjusts its weights.',
      keyTerms: ['neural network', 'training data', 'algorithm'],
      brief: 'neural network learning from data',
    }),
    style: buildStyleProfile({
      animationTheme: 'modern',
      analysis: { visualStyle: 'clean educational illustration', domain: 'technology' },
    }),
    expect: /neural|training|algorithm|intelligence/,
    type: 'illustration',
  },
  {
    name: 'the solar system',
    scene: scene({
      id: 'scene-1',
      caption: 'The planets orbit the Sun, and gravity keeps every planet in its orbit.',
      keyTerms: ['solar system', 'planet', 'orbit', 'gravity'],
      brief: 'planets orbiting the sun',
    }),
    style: buildStyleProfile({
      animationTheme: 'modern',
      analysis: { visualStyle: 'diagram of planetary motion', domain: 'astronomy' },
    }),
    expect: /planet|orbit|solar|gravity/,
    type: 'scientific_diagram',
  },
  {
    name: 'climate change',
    scene: scene({
      id: 'scene-1',
      caption: 'Greenhouse gases trap heat, so the climate warms and glaciers melt.',
      keyTerms: ['climate change', 'greenhouse gas', 'glacier'],
      brief: 'greenhouse effect warming the planet',
    }),
    style: buildStyleProfile({
      animationTheme: 'modern',
      analysis: { visualStyle: 'labelled diagram of the greenhouse effect', domain: 'environmental science' },
    }),
    expect: /climate|greenhouse|glacier|heat/,
    type: 'scientific_diagram',
  },
  {
    name: 'electricity',
    scene: scene({
      id: 'scene-1',
      caption: 'Electrons flow through a circuit, and voltage pushes the current.',
      keyTerms: ['electricity', 'circuit', 'voltage'],
      brief: 'electric circuit with flowing electrons',
    }),
    style: buildStyleProfile({
      animationTheme: 'modern',
      analysis: { visualStyle: 'technical diagram', domain: 'physics' },
    }),
    expect: /electric|circuit|voltage|electron/,
    type: 'scientific_diagram',
  },
];

describe('scene-to-visual requirements across unrelated subjects', () => {
  it('derives usable searches from each subject instead of a topic table', () => {
    const allQueries: string[] = [];
    for (const subject of subjects) {
      const requirement = buildVisualRequirements(subject.scene, {
        anchor: subject.scene.keyTerms?.[0]?.split(' ')[0] ?? '',
        style: subject.style,
        limit: 3,
      });

      expect(requirement.searchQueries.length, `${subject.name} needs queries`).toBeGreaterThan(0);
      expect(requirement.searchQueries.length).toBeLessThanOrEqual(4);
      expect(
        requirement.searchQueries.some((query) => subject.expect.test(query.toLowerCase())),
        `${subject.name}: ${requirement.searchQueries.join(', ')}`,
      ).toBe(true);
      expect(requirement.assetTypes).toContain(subject.type);
      expect(requirement.preferredFormats.length).toBeGreaterThan(0);
      expect(requirement.reason).toContain(subject.scene.id);
      allQueries.push(...requirement.searchQueries.map((query) => query.toLowerCase()));
    }

    // Different subjects must not collapse onto one template query.
    expect(new Set(allQueries).size).toBe(allQueries.length);
  });

  it('infers animation and map requirements from explicit scene language', () => {
    const animated = scene({
      id: 'scene-9',
      caption: 'Watch the animated globe spin as the machine rotates.',
      keyTerms: ['globe', 'rotation'],
      brief: 'animated rotating globe',
    });
    const style = buildStyleProfile({ animationTheme: 'modern' });
    const types = inferAssetTypes(animated, style);
    expect(types).toContain('animation');

    const mapped = scene({
      id: 'scene-10',
      caption: 'This map shows the country borders across the continent.',
      keyTerms: ['map', 'country', 'border'],
      brief: 'political map of the continent',
    });
    expect(inferAssetTypes(mapped, style)).toContain('map');
  });

  it('builds one requirement per scene with a deduplicated query list', () => {
    const storyboard = buildStoryboardRequirements(
      subjects.slice(0, 3).map((subject, index) => ({ ...subject.scene, id: `scene-${index + 1}` })),
      { style: subjects[0]!.style, limit: 2 },
    );
    expect(storyboard.requirements).toHaveLength(3);
    expect(storyboard.queries.length).toBeGreaterThanOrEqual(3);
    expect(new Set(storyboard.queries).size).toBe(storyboard.queries.length);
    expect(storyboard.assetTypes).toContain('illustration');
  });
});

describe('style profile', () => {
  it('maps the animation theme to a consistent visual language', () => {
    expect(buildStyleProfile({ animationTheme: 'minimal' })).toMatchObject({
      style: 'minimal_line',
      allowPhotographs: false,
    });
    expect(buildStyleProfile({ animationTheme: 'playful' })).toMatchObject({
      style: 'playful_illustration',
      colorPalette: 'vibrant',
    });
  });

  it('opts into photography when the analysis asks for it', () => {
    const photo = buildStyleProfile({
      animationTheme: 'modern',
      analysis: { visualStyle: 'photorealistic documentary', domain: 'general' },
    });
    expect(photo.style).toBe('photorealistic');
    expect(photo.allowPhotographs).toBe(true);

    const historical = buildStyleProfile({
      animationTheme: 'modern',
      analysis: { visualStyle: 'historical photograph', domain: 'history' },
    });
    expect(historical.style).toBe('historical_archive');
  });

  it('keeps diagrams first for scientific content', () => {
    const profile = buildStyleProfile({
      animationTheme: 'modern',
      analysis: { visualStyle: 'clean educational illustration', domain: 'biology' },
    });
    expect(profile.preferredAssetTypes[0]).toBe('scientific_diagram');
  });
});
