import { describe, expect, it } from 'vitest';
import {
  bhlIllustrationPages,
  bhlLicense,
  phylopicCandidateList,
  phylopicLicense,
  phylopicNodeName,
  redactUrl,
  tintSilhouetteSvg,
  type BhlItem,
  type PhylopicImage,
  type PhylopicNode,
} from '../services/asset.discovery.js';

describe('PhyloPic', () => {
  it('reads the licence and the scientific name', () => {
    expect(phylopicLicense('https://creativecommons.org/publicdomain/mark/1.0/').name).toBe(
      'Public domain',
    );
    expect(phylopicLicense('https://creativecommons.org/licenses/by/4.0/').name).toBe('CC BY 4.0');
    expect(phylopicLicense('https://creativecommons.org/licenses/by-sa/3.0/').name).toBe(
      'CC BY-SA 3.0',
    );
    expect(phylopicLicense(undefined).name).toBe('See PhyloPic');

    expect(
      phylopicNodeName({
        names: [
          { class: 'citation', text: '(Linnaeus 1758)' },
          { class: 'scientific', text: 'Vulpes lagopus' },
        ],
      }),
    ).toBe('Vulpes lagopus');
  });

  it('turns a node and its images into ranked candidates', () => {
    const node: PhylopicNode = {
      names: [{ class: 'scientific', text: 'Canis lupus' }],
    };
    const images: PhylopicImage[] = [
      {
        uuid: '8db421ba-4b42-4bd8-b948-5214ce122f57',
        _links: {
          vectorFile: {
            href: 'https://images.phylopic.org/images/8db421ba/vector.svg',
          },
          license: { href: 'https://creativecommons.org/publicdomain/mark/1.0/' },
          specificNode: { title: 'Canis lupus' },
        },
      },
      {
        uuid: 'untrusted',
        _links: {
          vectorFile: { href: 'https://example.com/not-a-silhouette.svg' },
        },
      },
    ];

    const candidates = phylopicCandidateList(node, images, 'canis lupus');
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      provider: 'phylopic',
      id: '8db421ba-4b42-4bd8-b948-5214ce122f57',
      name: 'Canis lupus',
      format: 'svg',
      colorful: false,
    });
    expect(candidates[0]?.license.name).toBe('Public domain');
  });

  it('tints the black vector files so they show on the dark tiles', () => {
    const tinted = tintSilhouetteSvg('<svg><g fill="#000000"><path d="M0 0"/></g></svg>');
    expect(tinted).toContain('fill="#F4EBDD"');
    expect(tinted).not.toContain('#000000');
  });
});

describe('Biodiversity Heritage Library', () => {
  const item: BhlItem = {
    CopyrightStatus: 'Public Domain',
    Pages: [
      {
        PageID: 1,
        FullSizeImageUrl: 'https://www.biodiversitylibrary.org/pageimage/1',
        PageTypes: [{ PageTypeName: 'Text' }],
      },
      {
        PageID: 2,
        FullSizeImageUrl: 'https://www.biodiversitylibrary.org/pageimage/2',
        PageTypes: [{ PageTypeName: 'Illustration' }],
      },
      {
        PageID: 3,
        FullSizeImageUrl: 'https://www.biodiversitylibrary.org/pageimage/3',
        PageTypes: [{ PageTypeName: 'Illustration' }],
      },
      {
        PageID: 4,
        FullSizeImageUrl: 'https://www.biodiversitylibrary.org/pageimage/4',
        PageTypes: [{ PageTypeName: 'Illustration' }],
      },
      {
        PageID: 5,
        PageTypes: [{ PageTypeName: 'Illustration' }],
      },
    ],
  };

  it('keeps only illustration pages that have a usable scan', () => {
    expect(bhlIllustrationPages(item, 2).map((page) => page.PageID)).toEqual([2, 3]);
  });

  it('accepts public-domain and openly-licensed items only', () => {
    expect(bhlLicense({ CopyrightStatus: 'Public Domain' })?.name).toBe('Public domain');
    expect(bhlLicense({ CopyrightStatus: 'No known copyright restrictions' })?.name).toBe(
      'Public domain',
    );
    expect(
      bhlLicense({
        CopyrightStatus: 'In Copyright',
        LicenseUrl: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
      })?.url,
    ).toBe('https://creativecommons.org/licenses/by-nc-sa/4.0/');
    expect(bhlLicense({ CopyrightStatus: 'In Copyright' })).toBeNull();
  });
});

describe('redactUrl', () => {
  it('never logs an API key', () => {
    expect(redactUrl('https://example.org/api3?op=Search&apikey=secret-value')).toBe(
      'https://example.org/api3?op=Search&apikey=***',
    );
    expect(redactUrl('https://example.org/api3?op=Search')).toBe(
      'https://example.org/api3?op=Search',
    );
  });
});
