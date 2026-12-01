import { describe, expect, it } from 'vitest';
import type { AssetCandidate } from '../services/asset.discovery.js';
import { buildStyleProfile } from '../services/asset.engine/style.js';
import { rankAssetCandidates, usableRankedCandidates } from '../services/asset.engine/ranker.js';

function candidate(overrides: Partial<AssetCandidate> & Pick<AssetCandidate, 'provider' | 'id' | 'name'>): AssetCandidate {
  return {
    tags: [],
    format: 'svg',
    url: `https://example.org/${overrides.id}.svg`,
    license: { name: 'CC0 1.0', url: 'https://creativecommons.org/publicdomain/zero/1.0/' },
    score: 1,
    ...overrides,
  };
}

const flatStyle = buildStyleProfile({
  animationTheme: 'modern',
  analysis: { visualStyle: 'flat educational illustration', domain: 'general' },
});

const scienceStyle = buildStyleProfile({
  animationTheme: 'modern',
  analysis: { visualStyle: 'labelled scientific diagram', domain: 'biology' },
});

describe('asset ranking', () => {
  it('prefers a flat vector over a prettier stock photo in a flat-illustration video', () => {
    const vector = candidate({
      provider: 'iconify',
      id: 'heart',
      name: 'heart anatomy',
      format: 'svg',
      colorful: true,
      width: 512,
      height: 512,
      transparent: true,
      score: 1,
    });
    const photo = candidate({
      provider: 'pexels',
      id: '99',
      name: 'heart anatomy photo',
      format: 'jpg',
      width: 2400,
      height: 1600,
      transparent: false,
      license: { name: 'Pexels License' },
      score: 1.2,
    });

    const ranked = rankAssetCandidates([photo, vector], {
      query: 'heart anatomy',
      style: flatStyle,
      assetTypes: ['illustration'],
      preferredFormats: ['svg', 'png'],
    });

    expect(ranked[0]?.candidate.id).toBe('heart');
    expect(ranked[0]?.reasons.some((reason) => reason.includes('fits the video'))).toBe(true);
    expect(ranked[1]?.reasons.some((reason) => reason.includes('clashes'))).toBe(true);
    expect(ranked[0]?.reasons.some((reason) => reason.includes('transparent'))).toBe(true);
  });

  it('prioritises a reliable source for scientific diagrams over a generic photo', () => {
    const diagram = candidate({
      provider: 'wikimedia',
      id: 'File:Heart.svg',
      name: 'labelled heart diagram',
      format: 'png',
      width: 900,
      height: 700,
      license: { name: 'CC BY-SA 4.0', url: 'https://creativecommons.org/licenses/by-sa/4.0/' },
    });
    const photo = candidate({
      provider: 'pexels',
      id: '1',
      name: 'doctor holding a heart model',
      format: 'jpg',
      width: 3000,
      height: 2000,
      license: { name: 'Pexels License' },
    });

    const ranked = rankAssetCandidates([photo, diagram], {
      style: scienceStyle,
      assetTypes: ['scientific_diagram'],
      preferredFormats: ['png', 'svg'],
    });

    expect(ranked[0]?.candidate.provider).toBe('wikimedia');
    expect(ranked[0]?.reasons.join(' ')).toMatch(/reliable|transparent|CC BY-SA/);
    expect(ranked[0]?.license.attributionRequired).toBe(true);
  });

  it('flags blocked licences and never returns them as usable', () => {
    const blocked = candidate({
      provider: 'openverse',
      id: 'nc',
      name: 'heart',
      license: { name: 'CC BY-NC 4.0' },
    });
    const usable = candidate({ provider: 'openmoji', id: 'ok', name: 'heart' });

    const ranked = rankAssetCandidates([blocked, usable], { style: flatStyle });
    const refused = ranked.find((entry) => entry.candidate.id === 'nc');
    expect(refused?.blocked).toBe(true);
    expect(refused?.reasons.join(' ')).toContain('Non-commercial');

    expect(usableRankedCandidates([blocked, usable], { style: flatStyle }).map((entry) => entry.candidate.id))
      .toEqual(['ok']);
  });

  it('records resolution, format and duplicate reasons', () => {
    const first = candidate({
      provider: 'nasa',
      id: 'pia-1',
      name: 'planet',
      format: 'jpg',
      width: 1200,
      height: 800,
      license: { name: 'NASA public domain' },
      score: 1.1,
    });
    const duplicate = candidate({
      provider: 'nasa',
      id: 'pia-1',
      name: 'planet',
      format: 'jpg',
      width: 1200,
      height: 800,
      license: { name: 'NASA public domain' },
      score: 1,
    });

    const ranked = rankAssetCandidates([first, duplicate], {
      query: 'planet',
      style: scienceStyle,
      assetTypes: ['photograph'],
      preferredFormats: ['jpg'],
    });

    expect(ranked[0]?.reasons).toContain('1200×800');
    expect(ranked[0]?.reasons.some((reason) => reason.includes('matches “planet”'))).toBe(true);
    expect(ranked[1]?.reasons).toContain('duplicate of an earlier result');
    expect(ranked[1]!.score).toBeLessThan(ranked[0]!.score);
  });

  it('reports when a source does not publish dimensions', () => {
    const ranked = rankAssetCandidates(
      [candidate({ provider: 'iconify', id: 'x', name: 'unknown size' })],
      { style: flatStyle },
    );
    expect(ranked[0]?.reasons).toContain('resolution not reported by the source');
  });
});
