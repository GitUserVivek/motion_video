import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { resolveAssetFile } from './asset.library.js';
import type { SceneAssetUse } from './storyboard.visuals.js';

/**
 * File the artwork a job used inside its own output folder.
 *
 * A render must not depend on the shared artwork library staying untouched: a
 * downloaded file can be replaced or deleted later, and then the storyboard's
 * data URLs no longer say where the picture came from. Every job therefore keeps
 * a copy of what it used (`assets/accepted/`) and of the candidates the verifier
 * turned down (`assets/rejected/`), so the video and its source images move,
 * back up and get reviewed as one folder.
 */

export interface JobArtworkEntry {
  asset: string;
  /** Job-relative path, e.g. `assets/accepted/leaf-1a2b3c4d.svg`. */
  file: string;
  /** Why a rejected candidate was not used. */
  reason?: string;
}

export interface JobArtworkSummary {
  accepted: JobArtworkEntry[];
  rejected: JobArtworkEntry[];
  /** Ids whose source file was missing or could not be copied. */
  missing: string[];
}

/** Keep the original file name; disambiguate only when two ids share it. */
function safeFileName(id: string, taken: Set<string>): string {
  const base = (id.split('/').pop() ?? 'artwork')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^\.+/, '');
  if (base && !taken.has(base)) return base;
  const ext = path.extname(base || 'artwork');
  const stem = path.basename(base || 'artwork', ext) || 'artwork';
  return `${stem}-${crypto.createHash('sha1').update(id).digest('hex').slice(0, 6)}${ext}`;
}

export function collectJobArtwork(
  uses: SceneAssetUse[],
  targetDir: string,
  resolve: (id: string) => { filePath: string; ext: string } | null = resolveAssetFile,
): JobArtworkSummary {
  const summary: JobArtworkSummary = { accepted: [], rejected: [], missing: [] };
  const jobDir = path.dirname(targetDir);
  const acceptedIds = new Set(
    uses.map((use) => use.asset).filter((id): id is string => Boolean(id)),
  );

  // A candidate that was rejected for one tile and used for another is an
  // accepted picture, not a rejected one.
  const rejected = new Map<string, string>();
  for (const use of uses) {
    for (const item of use.rejected ?? []) {
      if (acceptedIds.has(item.asset) || rejected.has(item.asset)) continue;
      rejected.set(item.asset, item.reason);
    }
  }

  const copied = new Map<string, string | null>();
  const copyInto = (bucket: 'accepted' | 'rejected', id: string): string | null => {
    const key = `${bucket}:${id}`;
    const done = copied.get(key);
    if (done !== undefined) return done;

    const source = resolve(id);
    if (!source) {
      if (!summary.missing.includes(id)) summary.missing.push(id);
      copied.set(key, null);
      return null;
    }

    const dir = path.join(targetDir, bucket);
    const taken = new Set(
      [...copied.values()]
        .filter((file): file is string => Boolean(file))
        .filter((file) => file.startsWith(`assets/${bucket}/`))
        .map((file) => path.basename(file)),
    );
    const dest = path.join(dir, safeFileName(id, taken));
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(source.filePath, dest);
    } catch {
      if (!summary.missing.includes(id)) summary.missing.push(id);
      copied.set(key, null);
      return null;
    }

    const relative = path.relative(jobDir, dest).split(path.sep).join('/');
    copied.set(key, relative);
    return relative;
  };

  const seenAccepted = new Set<string>();
  for (const use of uses) {
    if (!use.asset || seenAccepted.has(use.asset)) continue;
    seenAccepted.add(use.asset);
    const file = copyInto('accepted', use.asset);
    if (file) summary.accepted.push({ asset: use.asset, file });
  }

  for (const [id, reason] of rejected) {
    const file = copyInto('rejected', id);
    if (file) summary.rejected.push({ asset: id, file, reason });
  }

  return summary;
}
