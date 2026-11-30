import { getDb } from '../db/db.js';
import type { ScriptAssetPick } from '@edumotion/shared';
import { resolveAssetById, type MatchedAsset } from './asset.library.js';
import { pinKeys } from './storyboard.visuals.js';

/**
 * Artwork the user picked on Review Script.
 *
 * Picks live in the settings key/value store, one row per script, because they
 * are a small editable list rather than a new entity: the scene ids do not exist
 * yet (the storyboard is planned after approval), so each pick is keyed by the
 * word/label it illustrates and is applied by that key at render time.
 */
const KEY_PREFIX = 'script_asset_picks:';

function storageKey(scriptId: string): string {
  return `${KEY_PREFIX}${scriptId}`;
}

function sanitize(value: unknown): ScriptAssetPick[] {
  if (!Array.isArray(value)) return [];
  const picks: ScriptAssetPick[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    const key = typeof record['key'] === 'string' ? record['key'].trim() : '';
    const label = typeof record['label'] === 'string' ? record['label'].trim() : '';
    const assetId = typeof record['assetId'] === 'string' ? record['assetId'].trim() : '';
    if (!key || !label || !assetId) continue;
    picks.push({
      key,
      label,
      icon: typeof record['icon'] === 'string' ? record['icon'] : 'book',
      ...(typeof record['word'] === 'string' ? { word: record['word'] } : {}),
      assetId,
    });
  }
  return picks;
}

class ScriptAssetPicksService {
  list(scriptId: string): ScriptAssetPick[] {
    const row = getDb()
      .prepare('SELECT value FROM settings WHERE key = ?')
      .get(storageKey(scriptId)) as { value?: string } | undefined;
    if (!row?.value) return [];
    try {
      return sanitize(JSON.parse(row.value));
    } catch {
      return [];
    }
  }

  replace(scriptId: string, picks: ScriptAssetPick[]): ScriptAssetPick[] {
    const clean = sanitize(picks);
    getDb()
      .prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
      .run(storageKey(scriptId), JSON.stringify(clean));
    return clean;
  }

  /**
   * Resolve every pick to its file and index it by label, word and icon, so a
   * storyboard tile can match a pick even when the model labels it differently
   * from the caption word the user chose.
   */
  resolvedPins(scriptId: string): Map<string, MatchedAsset> {
    const pins = new Map<string, MatchedAsset>();
    for (const pick of this.list(scriptId)) {
      const asset = resolveAssetById(pick.assetId);
      if (!asset) continue;
      for (const value of [pick.key, pick.label, pick.word, pick.icon]) {
        if (!value) continue;
        for (const key of pinKeys(value)) {
          if (!pins.has(key)) pins.set(key, asset);
        }
      }
    }
    return pins;
  }
}

export const scriptAssetPicksService = new ScriptAssetPicksService();
