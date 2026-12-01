import type { AssetLicense } from '../asset.discovery.js';

/**
 * Licence suitability for an educational video.
 *
 * "On the internet" is not a licence. Every asset is classified before it may
 * be downloaded, and the default policy is strict: a licence we cannot identify,
 * or one that forbids commercial use / modification, is rejected instead of
 * being used quietly. `ASSET_LICENSE_POLICY=permissive` is the explicit opt-out
 * for a local, non-commercial classroom setup.
 */

export type LicensePolicy = 'strict' | 'permissive';
export type PermissionState = 'allowed' | 'not_allowed' | 'unknown';
export type LicenseVerdict = 'allowed' | 'attribution' | 'blocked';

export interface LicenseAssessment {
  verdict: LicenseVerdict;
  commercialUse: PermissionState;
  modification: PermissionState;
  attributionRequired: boolean;
  /** One sentence safe to show in the UI or write to the credits file. */
  reason: string;
  licenseName: string;
  licenseUrl?: string;
  attribution?: string;
}

export interface AttributionRecord {
  title: string;
  sourceUrl?: string;
  provider: string;
  creator?: string;
  licenseName: string;
  licenseUrl?: string;
  attribution?: string;
  commercialUse: PermissionState;
  modification: PermissionState;
  attributionRequired: boolean;
  downloadedAt: string;
  originalFilename: string;
  localPath: string;
  /** Why the licence was accepted, for the audit trail. */
  licenseReason: string;
}

function nameOf(license: AssetLicense | undefined): string {
  return (license?.name ?? '').trim();
}

function blocked(
  reason: string,
  license: AssetLicense | undefined,
  modification: PermissionState = 'unknown',
): LicenseAssessment {
  return {
    verdict: 'blocked',
    commercialUse: 'not_allowed',
    modification,
    attributionRequired: false,
    reason,
    licenseName: nameOf(license) || 'Unknown',
    ...(license?.url ? { licenseUrl: license.url } : {}),
    ...(license?.attribution ? { attribution: license.attribution } : {}),
  };
}

function open(
  verdict: 'allowed' | 'attribution',
  options: {
    commercialUse?: PermissionState;
    modification?: PermissionState;
    attributionRequired?: boolean;
    reason: string;
  },
  license: AssetLicense | undefined,
): LicenseAssessment {
  return {
    verdict,
    commercialUse: options.commercialUse ?? 'allowed',
    modification: options.modification ?? 'allowed',
    attributionRequired: options.attributionRequired ?? verdict === 'attribution',
    reason: options.reason,
    licenseName: nameOf(license) || 'Unknown',
    ...(license?.url ? { licenseUrl: license.url } : {}),
    ...(license?.attribution ? { attribution: license.attribution } : {}),
  };
}

/**
 * Classify a licence by its reported name and URL. Ordered most-restrictive
 * first, so "CC BY-NC-SA" is caught before the generic "CC BY" rule.
 */
export function assessLicense(
  license: AssetLicense | undefined,
  policy: LicensePolicy = 'strict',
): LicenseAssessment {
  const name = nameOf(license);
  const url = (license?.url ?? '').toLowerCase();
  const haystack = `${name} ${url}`.toLowerCase();

  if (!name) {
    return policy === 'strict'
      ? blocked('No licence information: rejected under the strict licence policy.', license)
      : {
          verdict: 'allowed',
          commercialUse: 'unknown',
          modification: 'unknown',
          attributionRequired: false,
          reason: 'No licence information; allowed only because the permissive policy is set.',
          licenseName: 'Unknown',
        };
  }

  if (/\b(nc|non-?commercial)\b|\/by-nc|\/by-nc-|\/nc\//.test(haystack)) {
    return blocked('Non-commercial licence: not suitable for publication.', license);
  }
  if (/\bnd\b|no-?deriv|\/by-nd|\/nd\//.test(haystack)) {
    return blocked(
      'No-derivatives licence: the asset may not be adapted for the video.',
      license,
      'not_allowed',
    );
  }
  if (/editorial use only|all rights reserved|copyright(?! status)|proprietary/.test(haystack)) {
    return blocked('Restricted licence (editorial/all rights reserved).', license);
  }

  if (/public domain|cc0|creative commons zero|\/publicdomain\/|\/zero\//.test(haystack)) {
    return open('allowed', { reason: 'Public domain / CC0: unrestricted use.' }, license);
  }
  if (/\bnasa\b/.test(haystack) && /public domain/.test(haystack)) {
    return open('allowed', {
      attributionRequired: false,
      reason: 'NASA public domain; credit NASA as a courtesy.',
    }, license);
  }
  if (/cc[ -]?by-sa|\/by-sa\//.test(haystack)) {
    return open('attribution', {
      attributionRequired: true,
      reason: 'CC BY-SA: usable with attribution; adaptations share the same licence.',
    }, license);
  }
  if (/cc[ -]?by\b|\/by\//.test(haystack)) {
    return open('attribution', {
      attributionRequired: true,
      reason: 'CC BY: usable with attribution.',
    }, license);
  }
  if (/pexels license|unsplash license/.test(haystack)) {
    return open('allowed', {
      attributionRequired: false,
      reason: 'Free stock licence: commercial use allowed; credit the photographer as a courtesy.',
    }, license);
  }
  if (/lottie simple license/.test(haystack)) {
    return open('allowed', {
      attributionRequired: false,
      reason: 'Lottie Simple License: commercial use and modification allowed (no standalone redistribution).',
    }, license);
  }
  if (/flaticon/.test(haystack)) {
    return open('attribution', {
      attributionRequired: true,
      reason: 'Flaticon free licence: attribution required.',
    }, license);
  }
  if (/\b(mit|apache|bsd|mpl|isc|ofl|sil open font|gfdl)\b/.test(haystack)) {
    return open('attribution', {
      attributionRequired: true,
      reason: 'Open-source licence: attribution/licence notice required.',
    }, license);
  }
  if (/see |unknown|check|terms|licen[cs]e/.test(haystack)) {
    return policy === 'strict'
      ? blocked('Licence not identifiable from the source metadata: rejected under the strict policy.', license)
      : {
          verdict: 'allowed',
          commercialUse: 'unknown',
          modification: 'unknown',
          attributionRequired: true,
          reason: 'Unverified licence allowed by the permissive policy; check the source before publishing.',
          licenseName: name,
          ...(license?.url ? { licenseUrl: license.url } : {}),
          ...(license?.attribution ? { attribution: license.attribution } : {}),
        };
  }

  return policy === 'strict'
    ? blocked(`Unrecognised licence "${name}": rejected under the strict policy.`, license)
    : {
        verdict: 'allowed',
        commercialUse: 'unknown',
        modification: 'unknown',
        attributionRequired: true,
        reason: `Unrecognised licence "${name}" allowed by the permissive policy.`,
        licenseName: name,
        ...(license?.url ? { licenseUrl: license.url } : {}),
        ...(license?.attribution ? { attribution: license.attribution } : {}),
      };
}

/** True when the strict policy may use this licence (with or without credit). */
export function isUsableLicense(license: AssetLicense | undefined, policy: LicensePolicy = 'strict'): boolean {
  return assessLicense(license, policy).verdict !== 'blocked';
}

/** Credit line required (or requested) for one asset. */
export function creditLine(record: AttributionRecord): string {
  const parts = [record.title || record.localPath];
  if (record.creator) parts.push(`by ${record.creator}`);
  parts.push(`(${record.licenseName})`);
  if (record.sourceUrl) parts.push(record.sourceUrl);
  if (record.attributionRequired) parts.push('— attribution required');
  return parts.join(' ');
}

/** Human-readable credits block written next to every rendered video. */
export function buildAttributionReport(records: AttributionRecord[]): string {
  if (records.length === 0) {
    return [
      'Visual assets used by this video',
      '',
      'No externally sourced files were used; all visuals were drawn by the renderer or uploaded by the user.',
      '',
    ].join('\n');
  }

  const lines = [
    'Visual assets used by this video',
    '',
    'Each file below was downloaded from the named source. Keep this file with the video.',
    '',
  ];
  for (const record of [...records].sort((a, b) => a.localPath.localeCompare(b.localPath))) {
    lines.push(`- ${creditLine(record)}`);
    lines.push(`  file: ${record.localPath}`);
    if (record.originalFilename !== record.localPath) {
      lines.push(`  original filename: ${record.originalFilename}`);
    }
    if (record.licenseUrl) lines.push(`  licence: ${record.licenseUrl}`);
    lines.push(
      `  commercial use: ${record.commercialUse}; modification: ${record.modification}; ` +
        `attribution required: ${record.attributionRequired ? 'yes' : 'no'}`,
    );
    lines.push(`  downloaded: ${record.downloadedAt}`);
    lines.push(`  licence check: ${record.licenseReason}`);
  }
  lines.push('');
  return lines.join('\n');
}
