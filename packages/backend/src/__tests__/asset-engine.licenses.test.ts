import { describe, expect, it } from 'vitest';
import {
  assessLicense,
  buildAttributionReport,
  isUsableLicense,
  type AttributionRecord,
} from '../services/asset.engine/licenses.js';

const ccBy = { name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/', attribution: 'A. Creator' };
const ccBySa = { name: 'CC BY-SA 3.0', url: 'https://creativecommons.org/licenses/by-sa/3.0/' };

describe('licence policy', () => {
  it('accepts public-domain and open licences with the right obligations', () => {
    expect(assessLicense({ name: 'Public domain' }).verdict).toBe('allowed');
    expect(assessLicense({ name: 'CC0 1.0' }).commercialUse).toBe('allowed');

    const by = assessLicense(ccBy);
    expect(by.verdict).toBe('attribution');
    expect(by.attributionRequired).toBe(true);
    expect(by.commercialUse).toBe('allowed');
    expect(assessLicense(ccBySa).verdict).toBe('attribution');
  });

  it('accepts free stock and NASA terms', () => {
    expect(assessLicense({ name: 'Pexels License' }).verdict).toBe('allowed');
    expect(assessLicense({ name: 'Unsplash License' }).commercialUse).toBe('allowed');
    expect(assessLicense({ name: 'NASA public domain' }).verdict).toBe('allowed');
    expect(assessLicense({ name: 'Flaticon Free License (attribution required)' }).verdict).toBe(
      'attribution',
    );
  });

  it('blocks non-commercial, no-derivative and restricted licences', () => {
    expect(assessLicense({ name: 'CC BY-NC 4.0' }).verdict).toBe('blocked');
    expect(assessLicense({ name: 'CC BY-NC-SA 4.0' }).verdict).toBe('blocked');
    expect(assessLicense({ name: 'CC BY-ND 4.0' }).verdict).toBe('blocked');
    expect(assessLicense({ name: 'Editorial use only' }).verdict).toBe('blocked');
    expect(isUsableLicense({ name: 'CC BY-NC 4.0' })).toBe(false);
  });

  it('refuses unknown licences under strict policy but honours permissive', () => {
    const unknown = { name: 'See the museum website' };
    expect(assessLicense(unknown).verdict).toBe('blocked');
    expect(assessLicense(undefined).verdict).toBe('blocked');
    expect(assessLicense(unknown, 'permissive').verdict).toBe('allowed');
    expect(assessLicense(undefined, 'permissive').commercialUse).toBe('unknown');
  });
});

describe('attribution report', () => {
  const record: AttributionRecord = {
    title: 'Heart diagram',
    sourceUrl: 'https://commons.wikimedia.org/wiki/File:Heart.svg',
    provider: 'wikimedia',
    creator: 'A. Creator',
    licenseName: 'CC BY-SA 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
    commercialUse: 'allowed',
    modification: 'allowed',
    attributionRequired: true,
    downloadedAt: '2026-12-01T00:00:00.000Z',
    originalFilename: 'Heart.svg',
    localPath: 'auto/heart-1a2b3c4d.png',
    licenseReason: 'CC BY-SA: usable with attribution.',
  };

  it('records every field a licence report needs', () => {
    const report = buildAttributionReport([record]);
    expect(report).toContain('Heart diagram');
    expect(report).toContain('A. Creator');
    expect(report).toContain('CC BY-SA 4.0');
    expect(report).toContain(record.licenseUrl!);
    expect(report).toContain('commercial use: allowed');
    expect(report).toContain('attribution required: yes');
    expect(report).toContain('original filename: Heart.svg');
  });

  it('says so explicitly when nothing external was used', () => {
    const report = buildAttributionReport([]);
    expect(report).toContain('No externally sourced files');
  });
});
