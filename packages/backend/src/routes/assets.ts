import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { config } from '../config.js';
import { searchAssetImages, resetAssetCache } from '../services/asset.library.js';
import { assetDiscovery, buildAssetQueries, compactQuery, isUsableQuery } from '../services/asset.discovery.js';
import { INTEGRATED_SOURCES, manualSourceLinks } from '../services/asset.engine/registry.js';
import { processingCapabilities } from '../services/asset.engine/processor.js';
import { logInfo, logWarn } from '../logger.js';
import crypto from 'node:crypto';
import { sanitizeSvg } from '../services/asset.discovery.js';
import { AppError } from '../middleware/errorHandler.js';

/**
 * Preview endpoint for the artwork library.
 *
 * Matched artwork is inlined into the storyboard as `data:` URLs so a render
 * never downloads anything, which also meant the files themselves were not
 * reachable from the browser: the render page could only show file names. This
 * serves the same files, read-only and images only, from the artwork folders so
 * the UI can show what was actually picked.
 */

const MIME_BY_EXT: Record<string, string> = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

/** Roots the artwork matcher indexes; an id is relative to one of them. */
function artworkRoots(): string[] {
  return [config.storage.resourcesDir, config.storage.assetsDir];
}

function findAsset(relativePath: string): string | null {
  const segments = relativePath.split('/').filter((segment) => segment.length > 0);
  if (segments.length === 0) return null;
  if (segments.some((segment) => segment === '..' || segment === '.' || segment.includes('\0'))) {
    return null;
  }

  for (const root of artworkRoots()) {
    let realRoot: string;
    try {
      realRoot = fs.realpathSync(root);
    } catch {
      continue;
    }

    const target = path.resolve(realRoot, ...segments);
    if (!target.startsWith(realRoot + path.sep)) continue;

    try {
      // A symlink inside the library must not point at files outside it.
      const real = fs.realpathSync(target);
      if (!real.startsWith(realRoot + path.sep)) continue;
      if (!fs.statSync(real).isFile()) continue;
      return real;
    } catch {
      continue;
    }
  }

  return null;
}

const router = Router();

/**
 * Free-text artwork search for the confirmation board.
 *
 * Returns candidates from two sources:
 *  1. The local artwork library (already-downloaded or project assets) — instant.
 *  2. Live internet providers (Wikimedia Commons, Iconify/OpenMoji, etc.) via
 *     assetDiscovery — fetched on demand, cached to disk for one week.
 *
 * The live search runs in the background while the library results are returned
 * immediately. A second `?refresh=1` call (or just waiting and re-searching)
 * returns the enriched set once the download completes.
 *
 * Nothing is downloaded unless `assetDiscovery.isEnabled()` is true.
 */
router.get('/search', async (req, res) => {
  const query = typeof req.query['q'] === 'string' ? req.query['q'].trim() : '';
  if (query.length < 2) {
    res.json({ success: true, data: [] });
    return;
  }

  const q = query.slice(0, 80);
  const providersParam = typeof req.query['providers'] === 'string' ? req.query['providers'].trim() : '';
  const selectedProviders = providersParam ? providersParam.split(',').map((p) => p.trim()).filter(Boolean) : undefined;
  const compact = compactQuery(q);
  let usable = Boolean(compact && isUsableQuery(compact));
  // A free-text caption ("Have you ever wondered...") compacts to noise words,
  // which would silently disable the web search and return only the local
  // folder. Fall back to the content nouns buildAssetQueries extracts so a
  // pasted caption still reaches the providers instead of the cached library.
  let searchQuery = compact;
  if (!usable) {
    const derived = buildAssetQueries(q, 1);
    if (derived.length > 0) {
      searchQuery = compactQuery(derived[0]!);
      usable = Boolean(searchQuery && isUsableQuery(searchQuery));
    }
  }
  if (!usable && q.trim().length >= 3) {
    searchQuery = q.trim().slice(0, 80);
    usable = true;
  }

  // 1. Local library — available immediately
  const localResults = searchAssetImages(q, 24);

  const toResult = (asset: { id: string; source?: string; tokens: string[] }) => {
    const provenance = assetDiscovery.describeAsset(asset.id);
    return {
      id: asset.id,
      previewUrl: `/api/assets/${asset.id.split('/').map(encodeURIComponent).join('/')}`,
      source: asset.source ?? 'library',
      ...(asset.tokens.length > 0 ? { note: asset.tokens.slice(0, 4).join(' · ') } : {}),
      ...(provenance
        ? {
            provider: provenance.provider,
            license: provenance.licenseName,
            ...(provenance.licenseUrl ? { licenseUrl: provenance.licenseUrl } : {}),
            ...(provenance.author ? { author: provenance.author } : {}),
            ...(provenance.sourceUrl ? { sourceUrl: provenance.sourceUrl } : {}),
            attributionRequired: provenance.attributionRequired,
          }
        : {}),
    };
  };

  // 2. Live internet search — if discovery is enabled, fetch up to 12 results
  //    from Wikimedia, Iconify etc. and merge with local results.
  if (usable && assetDiscovery.isEnabled()) {
    try {
      logInfo('Assets', `Live artwork search: "${searchQuery}" providers=${selectedProviders && selectedProviders.length ? selectedProviders.join(',') : 'ALL'}`);
      await assetDiscovery.ensureAssetsForQueries([searchQuery!], 50, {}, selectedProviders, 5, true, true);
      resetAssetCache();

      // Re-query the library after the download so new files appear
      const enriched = searchAssetImages(q, 36);
      const seen = new Set<string>();
      const merged = enriched
        .map(toResult)
        .filter((r) => !seen.has(r.id) && seen.add(r.id));

      res.json({ success: true, data: merged, live: true });
      return;
    } catch (err) {
      logWarn(
        'Assets',
        `Live artwork search failed for "${q}": ` +
          (err instanceof Error ? err.message : String(err)),
      );
      // Fall through to local-only results
    }
  }

  const seen = new Set<string>();
  const results = localResults
    .map(toResult)
    .filter((r) => !seen.has(r.id) && seen.add(r.id));

  res.json({ success: true, data: results, live: false });
});

/**
 * Which sources exist, which are configured, and what has to be done manually.
 * Providers with no public API are returned as labelled search links only — the
 * engine never scrapes them.
 */
router.get('/sources', (req, res) => {
  const query = typeof req.query['q'] === 'string' ? req.query['q'].trim().slice(0, 120) : '';
  const enabled = new Set(config.assets.providers);
  const credentials: Record<string, string> = {
    bhl: config.assets.bhlApiKey,
    pexels: config.assets.pexelsApiKey,
    unsplash: config.assets.unsplashAccessKey,
    flaticon: config.assets.flaticonApiKey,
  };

  res.json({
    success: true,
    data: {
      query,
      licensePolicy: config.assets.licensePolicy,
      processing: processingCapabilities,
      integrated: INTEGRATED_SOURCES.map((source) => ({
        ...source,
        enabled: enabled.has(source.id),
        configured: !source.requiresCredentials || Boolean(credentials[source.id]?.trim()),
      })),
      manual: manualSourceLinks(query || 'educational illustration'),
    },
  });
});

router.post('/upload', (req, res) => {
  const body = req.body as { dataUrl?: unknown; mimeType?: unknown; name?: unknown };
  const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl : '';
  const mimeType = typeof body.mimeType === 'string' ? body.mimeType : '';
  const name = typeof body.name === 'string' ? body.name : 'uploaded-image';

  const match = /^data:(image\/(?:png|jpeg|webp|svg\+xml));base64,([\s\S]+)$/.exec(dataUrl);
  if (!match || match[1] !== mimeType) {
    throw new AppError('INVALID_ASSET', 'Invalid image data URL', 400);
  }

  let buffer: Buffer;
  try {
    buffer = Buffer.from(match[2] ?? '', 'base64');
  } catch {
    throw new AppError('INVALID_ASSET', 'Invalid base64 image', 400);
  }
  if (buffer.length === 0 || buffer.length > 5 * 1024 * 1024) {
    throw new AppError('INVALID_ASSET', 'Image must be smaller than 5 MB', 400);
  }

  const isSvg = mimeType === 'image/svg+xml';
  const ext = isSvg ? '.svg' : mimeType === 'image/png' ? '.png' : mimeType === 'image/webp' ? '.webp' : '.jpg';
  const dir = path.join(config.storage.resourcesDir, 'user-uploads');
  fs.mkdirSync(dir, { recursive: true });
  const storedName = `${crypto.randomUUID()}${ext}`;
  const filePath = path.join(dir, storedName);

  if (isSvg) {
    const cleaned = sanitizeSvg(buffer.toString('utf-8'));
    if (!cleaned) throw new AppError('INVALID_ASSET', 'Unsafe or invalid SVG', 400);
    fs.writeFileSync(filePath, cleaned, 'utf-8');
  } else {
    // Sniff raster bytes.
    const png = buffer[0] === 0x89 && buffer[1] === 0x50;
    const jpeg = buffer[0] === 0xff && buffer[1] === 0xd8;
    const webp = buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP';
    if ((mimeType === 'image/png' && !png) || (mimeType === 'image/jpeg' && !jpeg) || (mimeType === 'image/webp' && !webp)) {
      throw new AppError('INVALID_ASSET', 'Unsupported or mismatched image format', 400);
    }
    fs.writeFileSync(filePath, buffer);
  }

  resetAssetCache();
  const id = `user-uploads/${storedName}`;
  logInfo('Assets', `Uploaded artwork stored as ${id}`);
  res.status(201).json({
    success: true,
    data: {
      id,
      previewUrl: `/api/assets/${encodeURIComponent(id)}`,
      source: 'library',
      note: name,
    },
  });
});

router.get('/*', (req, res) => {
  let requested: string;
  try {
    requested = decodeURIComponent(req.path);
  } catch {
    res.status(400).json({
      success: false,
      error: { code: 'INVALID_PATH', message: 'Invalid asset path' },
    });
    return;
  }

  const file = findAsset(requested.replace(/^\/+/, ''));
  if (!file) {
    res.status(404).json({
      success: false,
      error: { code: 'ASSET_NOT_FOUND', message: 'Asset not found' },
    });
    return;
  }

  const ext = path.extname(file).toLowerCase();
  const mime = MIME_BY_EXT[ext];
  if (!mime) {
    // Only images are ever previewable; CREDITS.txt and friends stay private.
    res.status(404).json({
      success: false,
      error: { code: 'ASSET_NOT_FOUND', message: 'Asset not found' },
    });
    return;
  }

  res.set({
    'Content-Type': mime,
    'Cache-Control': 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
    // An SVG opened directly must not run script, even if a local file has some.
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:",
  });

  fs.readFile(file, (err, body) => {
    if (err) {
      res.status(404).json({
        success: false,
        error: { code: 'ASSET_NOT_FOUND', message: 'Asset not found' },
      });
      return;
    }
    res.send(body);
  });
});

export default router;
