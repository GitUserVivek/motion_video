import { describe, expect, it } from 'vitest';
import {
  contentHash,
  detectFormat,
  inspectImage,
  parseSvgDimensions,
  processingCapabilities,
  validateLottie,
} from '../services/asset.engine/processor.js';

/** Minimal PNG header: signature + IHDR fields the inspector reads. */
function png(width: number, height: number, colorType = 6): Buffer {
  const buffer = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  buffer[24] = 8;
  buffer[25] = colorType;
  return buffer;
}

/** Minimal baseline JPEG with an SOF0 segment. */
function jpeg(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(20);
  buffer[0] = 0xff;
  buffer[1] = 0xd8;
  buffer[2] = 0xff;
  buffer[3] = 0xc0;
  buffer.writeUInt16BE(17, 4);
  buffer[6] = 8;
  buffer.writeUInt16BE(height, 7);
  buffer.writeUInt16BE(width, 9);
  return buffer;
}

/** Minimal extended WebP header with an alpha flag. */
function webp(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(30);
  buffer.write('RIFF', 0, 'ascii');
  buffer.write('WEBP', 8, 'ascii');
  buffer.write('VP8X', 12, 'ascii');
  buffer[20] = 0x10;
  buffer.writeUIntLE(width - 1, 24, 3);
  buffer.writeUIntLE(height - 1, 27, 3);
  return buffer;
}

describe('format and dimension inspection', () => {
  it('sniffs real formats instead of file names', () => {
    expect(detectFormat(png(10, 10))).toBe('png');
    expect(detectFormat(jpeg(10, 10))).toBe('jpeg');
    expect(detectFormat(webp(10, 10))).toBe('webp');
    expect(detectFormat(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe('svg');
    expect(detectFormat(Buffer.from('{"v":"5.7.0"}'))).toBe('json');
    expect(detectFormat(Buffer.from('<html>Not found</html>'))).toBe('unknown');
  });

  it('reads PNG dimensions and alpha', () => {
    const info = inspectImage(png(640, 480));
    expect(info).toMatchObject({ format: 'png', width: 640, height: 480, hasAlpha: true });
    expect(info?.aspectRatio).toBeCloseTo(1.3333, 3);
    expect(inspectImage(png(640, 480, 2))?.hasAlpha).toBe(false);
  });

  it('reads JPEG and WebP dimensions', () => {
    expect(inspectImage(jpeg(800, 600))).toMatchObject({ width: 800, height: 600, hasAlpha: false });
    expect(inspectImage(webp(1024, 512))).toMatchObject({ width: 1024, height: 512, hasAlpha: true });
  });

  it('reads SVG dimensions from attributes or the viewBox', () => {
    expect(parseSvgDimensions('<svg width="120" height="60"></svg>')).toEqual({ width: 120, height: 60 });
    expect(parseSvgDimensions('<svg viewBox="0 0 200 100"></svg>')).toEqual({ width: 200, height: 100 });
    const info = inspectImage(Buffer.from('<svg viewBox="0 0 200 100"><path d="M0 0"/></svg>'));
    expect(info).toMatchObject({ format: 'svg', width: 200, height: 100, hasAlpha: true });
  });

  it('rejects tiny images and HTML masquerading as an image', () => {
    expect(inspectImage(png(16, 16))?.problems[0]).toContain('too small');
    expect(inspectImage(Buffer.from('<html>404</html>'))).toBeNull();
  });
});

describe('Lottie validation', () => {
  const base = { v: '5.7.4', w: 500, h: 300, fr: 30, ip: 0, op: 60, layers: [], assets: [] };

  it('accepts a well-formed animation and reports its shape', () => {
    expect(validateLottie(base)).toMatchObject({
      valid: true,
      width: 500,
      height: 300,
      frameRate: 30,
      layers: 0,
    });
  });

  it('rejects missing layers, bad timing and external images', () => {
    expect(validateLottie({ ...base, layers: undefined }).valid).toBe(false);
    expect(validateLottie({ ...base, op: 0 }).valid).toBe(false);
    expect(validateLottie('not json').valid).toBe(false);

    const external = validateLottie({
      ...base,
      assets: [{ id: 'image_0', p: 'https://example.com/remote.png', w: 10, h: 10 }],
    });
    expect(external.valid).toBe(false);
    expect(external.reasons.join(' ')).toContain('external image');
  });
});

describe('duplicate detection and capabilities', () => {
  it('hashes identical bytes deterministically', () => {
    const a = png(100, 100);
    const b = png(100, 100);
    expect(contentHash(a)).toBe(contentHash(b));
    expect(contentHash(a)).not.toBe(contentHash(png(100, 101)));
  });

  it('reports what the pipeline really supports', () => {
    expect(processingCapabilities.svgSanitisation).toBe(true);
    expect(processingCapabilities.lottieValidation).toBe(true);
    expect(processingCapabilities.backgroundRemoval).toBe(false);
    expect(processingCapabilities.rasterResizing).toBe(false);
  });
});
