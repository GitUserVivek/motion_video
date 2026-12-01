import crypto from 'crypto';

/**
 * Asset inspection and processing helpers.
 *
 * This is a dependency-free pipeline: format sniffing, image dimensions,
 * transparency detection, SVG structure and Lottie validation. It deliberately
 * does not decode pixels or resize with an image library — the renderer inlines
 * assets at tile size and the downloader keeps the ORIGINAL file untouched — so
 * "processing" here means proving a file is what it claims to be and recording
 * what it contains, not rewriting it.
 *
 * Background removal and raster conversion need a pixel pipeline that is not a
 * dependency of this project; they are reported as unsupported rather than
 * silently approximated (see `processingCapabilities`).
 */

export type AssetFileFormat = 'png' | 'jpeg' | 'gif' | 'webp' | 'svg' | 'json' | 'unknown';

export interface ImageInspection {
  format: AssetFileFormat;
  mime: string;
  bytes: number;
  width?: number;
  height?: number;
  aspectRatio?: number;
  /** true = alpha channel present, false = opaque, null = cannot tell. */
  hasAlpha: boolean | null;
  /** Why the file is unusable, when it is. */
  problems: string[];
}

export interface LottieInfo {
  valid: boolean;
  reasons: string[];
  version?: string;
  width?: number;
  height?: number;
  frameRate?: number;
  startFrame?: number;
  endFrame?: number;
  layers?: number;
}

/** Icons smaller than this are favicons or tracking pixels, not artwork. */
export const MIN_USEFUL_DIMENSION = 48;

const MIME_BY_FORMAT: Record<AssetFileFormat, string> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  json: 'application/json',
  unknown: 'application/octet-stream',
};

const EXT_BY_FORMAT: Partial<Record<AssetFileFormat, string>> = {
  png: 'png',
  jpeg: 'jpg',
  gif: 'gif',
  webp: 'webp',
  svg: 'svg',
  json: 'json',
};

export function extensionFor(format: AssetFileFormat): string | null {
  return EXT_BY_FORMAT[format] ?? null;
}

export function mimeFor(format: AssetFileFormat): string {
  return MIME_BY_FORMAT[format];
}

/** Sniff the real format, ignoring the file name or Content-Type. */
export function detectFormat(buffer: Buffer): AssetFileFormat {
  if (buffer.length >= 8 &&
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
    buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a) {
    return 'png';
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'jpeg';
  }
  if (buffer.length >= 6 && buffer.subarray(0, 6).toString('ascii') === 'GIF89a') return 'gif';
  if (buffer.length >= 6 && buffer.subarray(0, 6).toString('ascii') === 'GIF87a') return 'gif';
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp';
  }

  const head = buffer.subarray(0, Math.min(buffer.length, 4096)).toString('utf-8').replace(/^\uFEFF/, '').trimStart();
  if (head.startsWith('<')) {
    return /<svg[\s>]/i.test(buffer.toString('utf-8').slice(0, 20000)) ? 'svg' : 'unknown';
  }
  if (head.startsWith('{') || head.startsWith('[')) return 'json';
  return 'unknown';
}

function readPng(buffer: Buffer, inspection: ImageInspection): void {
  if (buffer.length < 26) {
    inspection.problems.push('Truncated PNG header.');
    return;
  }
  inspection.width = buffer.readUInt32BE(16);
  inspection.height = buffer.readUInt32BE(20);
  const colorType = buffer[25];
  // 4 = greyscale+alpha, 6 = truecolour+alpha; a tRNS chunk also supplies one.
  inspection.hasAlpha = colorType === 4 || colorType === 6 || buffer.includes(Buffer.from('tRNS'));
}

function readJpeg(buffer: Buffer, inspection: ImageInspection): void {
  inspection.hasAlpha = false;
  let offset = 2;
  const sof = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
  while (offset + 9 < buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset++;
      continue;
    }
    const marker = buffer[offset + 1] ?? 0;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0xff) {
      offset += marker === 0xff ? 1 : 2;
      continue;
    }
    if (marker === 0xda || marker === 0xd9) break;
    const length = buffer.readUInt16BE(offset + 2);
    if (length < 2) break;
    if (sof.has(marker)) {
      inspection.height = buffer.readUInt16BE(offset + 5);
      inspection.width = buffer.readUInt16BE(offset + 7);
      return;
    }
    offset += 2 + length;
  }
  inspection.problems.push('JPEG dimensions not found.');
}

function readGif(buffer: Buffer, inspection: ImageInspection): void {
  if (buffer.length < 10) {
    inspection.problems.push('Truncated GIF header.');
    return;
  }
  inspection.width = buffer.readUInt16LE(6);
  inspection.height = buffer.readUInt16LE(8);
  // A graphic-control extension with the transparency flag set means alpha.
  let transparent = false;
  const limit = Math.min(buffer.length - 8, 512 * 1024);
  for (let i = 0; i < limit; i++) {
    if (buffer[i] === 0x21 && buffer[i + 1] === 0xf9 && (buffer[i + 3] ?? 0) & 0x01) {
      transparent = true;
      break;
    }
  }
  inspection.hasAlpha = transparent;
}

function readWebp(buffer: Buffer, inspection: ImageInspection): void {
  const chunk = buffer.subarray(12, 16).toString('ascii');
  if (chunk === 'VP8X' && buffer.length >= 30) {
    const flags = buffer[20] ?? 0;
    inspection.hasAlpha = (flags & 0x10) !== 0;
    inspection.width = 1 + buffer.readUIntLE(24, 3);
    inspection.height = 1 + buffer.readUIntLE(27, 3);
    return;
  }
  if (chunk === 'VP8L' && buffer.length >= 25 && buffer[20] === 0x2f) {
    const b0 = buffer[21] ?? 0;
    const b1 = buffer[22] ?? 0;
    const b2 = buffer[23] ?? 0;
    const b3 = buffer[24] ?? 0;
    inspection.width = 1 + (((b1 & 0x3f) << 8) | b0);
    inspection.height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
    inspection.hasAlpha = true;
    return;
  }
  if (chunk === 'VP8 ' && buffer.length >= 30) {
    inspection.width = buffer.readUInt16LE(26) & 0x3fff;
    inspection.height = buffer.readUInt16LE(28) & 0x3fff;
    inspection.hasAlpha = false;
    return;
  }
  inspection.problems.push('Unsupported WebP chunk layout.');
}

/** Width/height of an SVG, from attributes or the viewBox. */
export function parseSvgDimensions(svg: string): { width?: number; height?: number } {
  const tag = svg.match(/<svg[^>]*>/i)?.[0] ?? '';
  const width = Number.parseFloat(tag.match(/\bwidth\s*=\s*["']([\d.]+)(?:px)?["']/i)?.[1] ?? '');
  const height = Number.parseFloat(tag.match(/\bheight\s*=\s*["']([\d.]+)(?:px)?["']/i)?.[1] ?? '');
  if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
    return { width, height };
  }
  const viewBox = tag.match(/\bviewBox\s*=\s*["']\s*[-\d.]+[,\s]+[-\d.]+[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
  const vbWidth = Number.parseFloat(viewBox?.[1] ?? '');
  const vbHeight = Number.parseFloat(viewBox?.[2] ?? '');
  return {
    ...(Number.isFinite(vbWidth) && vbWidth > 0 ? { width: vbWidth } : {}),
    ...(Number.isFinite(vbHeight) && vbHeight > 0 ? { height: vbHeight } : {}),
  };
}

/**
 * Inspect a downloaded buffer. Returns null for JSON (Lottie is validated
 * separately) and for anything that is not a usable image.
 */
export function inspectImage(buffer: Buffer): ImageInspection | null {
  const format = detectFormat(buffer);
  if (format === 'json' || format === 'unknown') return null;

  const inspection: ImageInspection = {
    format,
    mime: MIME_BY_FORMAT[format],
    bytes: buffer.byteLength,
    hasAlpha: null,
    problems: [],
  };

  if (format === 'png') readPng(buffer, inspection);
  else if (format === 'jpeg') readJpeg(buffer, inspection);
  else if (format === 'gif') readGif(buffer, inspection);
  else if (format === 'webp') readWebp(buffer, inspection);
  else if (format === 'svg') {
    const text = buffer.toString('utf-8');
    if (!/<svg[\s>]/i.test(text)) {
      inspection.problems.push('File is not a valid SVG document.');
    }
    const dims = parseSvgDimensions(text);
    inspection.width = dims.width;
    inspection.height = dims.height;
    // SVG documents have a transparent canvas unless a background rect covers it.
    inspection.hasAlpha = true;
  }

  if (inspection.width !== undefined && inspection.height !== undefined) {
    if (inspection.width <= 0 || inspection.height <= 0) {
      inspection.problems.push('Image has zero width or height.');
    } else {
      inspection.aspectRatio = Number((inspection.width / inspection.height).toFixed(4));
    }
  }

  if (
    inspection.width !== undefined &&
    inspection.height !== undefined &&
    Math.min(inspection.width, inspection.height) < MIN_USEFUL_DIMENSION
  ) {
    inspection.problems.push(
      `Image is too small (${inspection.width}×${inspection.height}); tiles need at least ${MIN_USEFUL_DIMENSION}px.`,
    );
  }

  return inspection;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function finiteNumber(value: unknown): number | undefined {
  const number = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''));
  return Number.isFinite(number) ? number : undefined;
}

/**
 * Validate a Lottie animation's shape without rendering it. Remotion needs a
 * Lottie player; this proves the JSON is safe to store and what it claims to be.
 */
export function validateLottie(input: unknown): LottieInfo {
  const root = asRecord(input);
  const reasons: string[] = [];
  if (!root) {
    return { valid: false, reasons: ['Lottie document is not a JSON object.'] };
  }

  const width = finiteNumber(root['w']);
  const height = finiteNumber(root['h']);
  const frameRate = finiteNumber(root['fr']);
  const startFrame = finiteNumber(root['ip']);
  const endFrame = finiteNumber(root['op']);
  const version = typeof root['v'] === 'string' ? root['v'] : undefined;
  const layers = Array.isArray(root['layers']) ? root['layers'] : null;

  if (!width || width <= 0) reasons.push('Missing or invalid width (w).');
  if (!height || height <= 0) reasons.push('Missing or invalid height (h).');
  if (!frameRate || frameRate <= 0) reasons.push('Missing or invalid frame rate (fr).');
  if (startFrame === undefined) reasons.push('Missing in-point (ip).');
  if (endFrame === undefined || (startFrame !== undefined && endFrame <= startFrame)) {
    reasons.push('Missing or invalid out-point (op).');
  }
  if (!layers) reasons.push('Missing layers array.');

  // Lottie has no executable content, but external image references must not be
  // trusted: they would be fetched at render time by a player. Embedded data
  // URIs are fine; anything that points at the network is rejected.
  const assets = Array.isArray(root['assets'])
    ? root['assets'].map(asRecord).filter((asset): asset is Record<string, unknown> => asset !== null)
    : [];
  for (const asset of assets) {
    const path = asset['p'];
    if (typeof path === 'string' && /^https?:\/\//i.test(path)) {
      reasons.push('Lottie references an external image; only embedded assets are allowed.');
      break;
    }
  }

  if (layers) {
    const assetIds = new Set(
      assets
        .map((asset) => asset['id'])
        .filter((id): id is string => typeof id === 'string'),
    );
    const orphan = layers.slice(0, 500).some((layer) => {
      const record = asRecord(layer);
      if (record?.['ty'] !== 2) return false;
      const refId = record['refId'];
      return typeof refId !== 'string' || !assetIds.has(refId);
    });
    if (orphan) reasons.push('An image layer references a missing embedded asset.');
  }

  return {
    valid: reasons.length === 0,
    reasons,
    ...(version ? { version } : {}),
    ...(width ? { width } : {}),
    ...(height ? { height } : {}),
    ...(frameRate ? { frameRate } : {}),
    ...(startFrame !== undefined ? { startFrame } : {}),
    ...(endFrame !== undefined ? { endFrame } : {}),
    ...(layers ? { layers: layers.length } : {}),
  };
}

export function contentHash(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

/** What this pipeline can and cannot do, reported to the user honestly. */
export const processingCapabilities = {
  svgValidation: true,
  svgSanitisation: true,
  svgRecoloring: true,
  rasterInspection: true,
  transparentBackgroundDetection: true,
  lottieValidation: true,
  duplicateDetection: true,
  dimensionDetection: true,
  rasterResizing: false,
  backgroundRemoval: false,
  formatConversion: false,
} as const;
