import crypto from 'crypto';
import type {
  AssetChoiceCandidate,
  AssetChoiceSlot,
  ScriptSceneAssets,
} from '@edumotion/shared';
import { deriveContentAnalysis } from './content.analysis.js';
import { assetDiscovery, compactQuery, isUsableQuery } from './asset.discovery.js';
import {
  assetSource,
  matchAssetImages,
  resetAssetCache,
  type MatchedAsset,
} from './asset.library.js';
import { planSceneAssetSlots, type PlannedAssetSlot } from './storyboard.visuals.js';
import { mappedTokens } from './text.language.js';
import { logInfo, logWarn } from '../logger.js';

/**
 * Artwork choices for Review Script.
 *
 * Before approval there is no storyboard and no audio, so scenes are derived
 * from the narration itself: a couple of sentences per scene, then the same
 * key-term rules the storyboard uses to decide what a scene needs a picture of.
 * Each required picture gets up to three candidates from the local artwork
 * library; when the library is thin, the automatic downloader is asked for those
 * specific words (bounded, best-effort) so the picker still offers a real
 * choice instead of three copies of one file.
 */

const MAX_SCENES = 8;
const SENTENCES_PER_SCENE = 2;
const OPTIONS_PER_SLOT = 3;
/** Network downloads allowed for one picker request; the rest reuse the library. */
const DISCOVERY_BUDGET = 6;
/** Downloads attempted for one required picture. */
const DISCOVERY_PER_SLOT = 2;
const CACHE_TTL_MS = 10 * 60 * 1000;
/** An empty result is retried soon: it usually means a provider was unreachable. */
const EMPTY_CACHE_TTL_MS = 60 * 1000;

interface CacheEntry {
  at: number;
  ttl: number;
  scenes: ScriptSceneAssets[];
}

const cache = new Map<string, CacheEntry>();

function splitSentences(text: string): string[] {
  return text
    .replace(/\r/g, '')
    .split(/\n+/)
    .flatMap((line) => line.split(/(?<=[.!?।॥])\s+/))
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

/** Group the narration into the scenes the picker shows. */
export function buildSceneCaptions(content: string): string[] {
  const sentences = splitSentences(content);
  if (sentences.length === 0) {
    const single = content.trim();
    return single ? [single] : [];
  }

  const sceneCount = Math.min(
    MAX_SCENES,
    Math.max(1, Math.ceil(sentences.length / SENTENCES_PER_SCENE)),
  );
  const perScene = Math.ceil(sentences.length / sceneCount);
  const captions: string[] = [];
  for (let i = 0; i < sentences.length; i += perScene) {
    captions.push(sentences.slice(i, i + perScene).join(' '));
  }
  return captions;
}

function previewUrl(id: string): string {
  return `/api/assets/${id.split('/').map(encodeURIComponent).join('/')}`;
}

function toCandidate(match: MatchedAsset): AssetChoiceCandidate {
  const provenance = assetDiscovery.describeAsset(match.id);
  return {
    id: match.id,
    previewUrl: previewUrl(match.id),
    source: assetSource(match.id),
    ...(match.tokens.length > 0 ? { note: match.tokens.slice(0, 4).join(' · ') } : {}),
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
}

/** A provider query for one slot, reduced to words a search API understands. */
function queriesFor(slot: PlannedAssetSlot): string[] {
  const raw = [slot.label, slot.icon, slot.word];
  const queries: string[] = [];
  for (const value of raw) {
    for (const candidate of [value, ...mappedTokens(value)]) {
      const compact = compactQuery(candidate);
      if (!compact || !isUsableQuery(compact)) continue;
      if (queries.includes(compact)) continue;
      queries.push(compact);
    }
  }
  return queries;
}

class AssetOptionsService {
  /** Required artwork for every scene, with up to three candidates per slot. */
  async getOptions(scriptId: string, content: string): Promise<ScriptSceneAssets[]> {
    const cacheKey = crypto
      .createHash('sha256')
      .update(`${scriptId}\n${content}`)
      .digest('hex');
    const cached = cache.get(cacheKey);
    if (cached && Date.now() - cached.at < cached.ttl) return cached.scenes;

    const analysis = deriveContentAnalysis({ script: content });
    const keyTerms = analysis.keyTerms.flatMap((term) => [
      term.term,
      ...term.synonyms,
      ...(term.visualCandidates ?? []),
    ]);
    const captions = buildSceneCaptions(content);
    let discoveryUsed = 0;

    const scenes: ScriptSceneAssets[] = [];
    for (const [index, caption] of captions.entries()) {
      const slots = planSceneAssetSlots(caption, analysis, 3);
      const usedIds = new Set<string>();
      const filled: AssetChoiceSlot[] = [];

      for (const slot of slots) {
        const matches = await this.candidatesFor(
          slot,
          caption,
          keyTerms,
          usedIds,
          () => discoveryUsed++,
          () => discoveryUsed,
        );
        for (const match of matches) usedIds.add(match.id);
        filled.push({
          key: slot.key,
          word: slot.word,
          label: slot.label,
          icon: slot.icon,
          why: slot.why,
          candidates: matches.map(toCandidate),
        });
      }

      scenes.push({ sceneId: `scene-${index + 1}`, caption, slots: filled });
    }

    if (discoveryUsed > 0) {
      logInfo(
        'Assets',
        `Review Script artwork options for ${scriptId}: ${discoveryUsed} download(s) for ${scenes.length} scene(s)`,
      );
    }
    const hasCandidates = scenes.some((scene) =>
      scene.slots.some((slot) => slot.candidates.length > 0),
    );
    cache.set(cacheKey, {
      at: Date.now(),
      ttl: hasCandidates ? CACHE_TTL_MS : EMPTY_CACHE_TTL_MS,
      scenes,
    });
    return scenes;
  }

  private async candidatesFor(
    slot: PlannedAssetSlot,
    caption: string,
    keyTerms: string[],
    exclude: Set<string>,
    reserveDiscovery: () => number,
    discoveryCount: () => number,
  ): Promise<MatchedAsset[]> {
    const lookup = (): MatchedAsset[] =>
      matchAssetImages(
        { icon: slot.icon, label: slot.label, narration: caption, keyTerms, exclude },
        8,
      );

    let matches = lookup().slice(0, OPTIONS_PER_SLOT);
    if (matches.length >= OPTIONS_PER_SLOT || !assetDiscovery.isEnabled()) return matches;

    const discoveryQueries = [...queriesFor(slot)];
    for (const kt of keyTerms) {
      const compact = compactQuery(kt);
      if (compact && isUsableQuery(compact) && !discoveryQueries.includes(compact)) {
        discoveryQueries.push(compact);
      }
    }

    let attempts = 0;
    for (const query of discoveryQueries) {
      if (matches.length >= OPTIONS_PER_SLOT) break;
      if (attempts >= DISCOVERY_PER_SLOT) break;
      if (discoveryCount() >= DISCOVERY_BUDGET) break;
      attempts++;
      reserveDiscovery();
      try {
        await assetDiscovery.ensureAssetsForQueries([query], 1);
        resetAssetCache();
        matches = lookup().slice(0, OPTIONS_PER_SLOT);
      } catch (err) {
        logWarn(
          'Assets',
          `Artwork search for "${query}" failed: ` +
            (err instanceof Error ? err.message : String(err)),
        );
      }
    }
    return matches;
  }
}

export const assetOptionsService = new AssetOptionsService();
