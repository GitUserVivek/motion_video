import fs from 'fs';
import type {
  AssetChoiceCandidate,
  AssetChoiceSlot,
  AssetTargetKind,
  ContentAnalysis,
  JobAssetPick,
  SceneChild,
  SceneInstruction,
  ScriptSceneAssets,
  StoryboardPlan,
} from '@edumotion/shared';
import { assetSource, matchAssetImages, resolveAssetById } from './asset.library.js';
import { assetDiscovery } from './asset.discovery.js';
import { jobFiles } from './job.files.js';
import type { SceneAssetUse } from './storyboard.visuals.js';

/**
 * Artwork confirmation between storyboard planning and rendering.
 *
 * The scene director decides what each scene needs a picture of, so the first
 * moment the pipeline knows the real tiles is after the storyboard exists — not
 * on the script approval page. The worker freezes the storyboard here, publishes
 * every tile with its candidates (including the built-in glyph), and resumes once
 * the user has confirmed all of them. Nothing is rendered on automatic guesses.
 */

export interface AssetSlotTarget {
  childIndex: number;
  kind: AssetTargetKind;
  index?: number;
  side?: string;
}

export interface ApprovalSlot extends AssetChoiceSlot {
  target: AssetSlotTarget;
  autoAssetId: string | null;
  /** Index into `uses`, so applying the pick updates the same audit row. */
  useIndex: number;
}

export interface ApprovalScene {
  sceneId: string;
  caption: string;
  slots: ApprovalSlot[];
}

export interface ApprovalDoc {
  status: 'awaiting' | 'confirmed';
  createdAt: string;
  durationMs: number;
  subtitleSource: string;
  audioPath: string;
  scenes: ApprovalScene[];
  uses: SceneAssetUse[];
  picks: JobAssetPick[];
}

interface Site extends AssetSlotTarget {
  label: string;
  icon: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalize(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/** The words a scene speaks, which explain why it needs a picture. */
export function sceneCaption(scene: SceneInstruction): string {
  const subtitle = (scene.children ?? []).find((child) => child.component === 'Subtitle');
  const entries = subtitle?.props['entries'];
  if (!Array.isArray(entries)) return '';
  return entries
    .map((entry) => (isRecord(entry) ? text(entry['text']) : ''))
    .filter(Boolean)
    .join(' ')
    .trim();
}

/**
 * Every place a picture can be attached in a scene, in the order the artwork
 * pass visited them, so a recorded pick can be mapped back to its tile.
 */
function sitesForScene(scene: SceneInstruction): Site[] {
  const sites: Site[] = [];
  (scene.children ?? []).forEach((child, childIndex) => {
    const props = child.props;

    if (Array.isArray(props['items'])) {
      props['items'].forEach((raw, index) => {
        if (!isRecord(raw)) return;
        const label = text(raw['label'] ?? raw['title']);
        if (!label) return;
        sites.push({
          childIndex,
          kind: 'item',
          index,
          label,
          icon: text(raw['icon']) || 'book',
        });
      });
      return;
    }

    if (Array.isArray(props['steps'])) {
      props['steps'].forEach((raw, index) => {
        if (!isRecord(raw)) return;
        const label = text(raw['label'] ?? raw['title'] ?? raw['text']);
        if (!label) return;
        sites.push({
          childIndex,
          kind: 'step',
          index,
          label,
          icon: text(raw['iconName'] ?? raw['icon']) || 'book',
        });
      });
      return;
    }

    if (Array.isArray(props['events'])) {
      props['events'].forEach((raw, index) => {
        if (!isRecord(raw)) return;
        const label = text(raw['title'] ?? raw['label']);
        if (!label) return;
        sites.push({ childIndex, kind: 'event', index, label, icon: 'book' });
      });
      return;
    }

    for (const side of ['left', 'right'] as const) {
      const pane = props[side];
      if (!isRecord(pane)) continue;
      const label = text(pane['content'] ?? pane['title'] ?? pane['label']);
      if (!label) continue;
      sites.push({
        childIndex,
        kind: 'side',
        side,
        label,
        icon: text(pane['icon']) || 'book',
      });
    }
    if (sites.some((site) => site.childIndex === childIndex)) return;

    // A callout explains the scene's own brief; every other single-image
    // component names its subject in props.
    const label = child.component === 'AnnotatedCallout'
      ? text(scene.visualBrief) || text(props['subject'])
      : text(props['label'] ?? props['title'] ?? props['type'] ?? props['subject'] ?? props['content']);
    if (!label) return;
    sites.push({
      childIndex,
      kind: 'single',
      label,
      icon: text(props['type'] ?? props['subject']) || 'book',
    });
  });
  return sites;
}

function previewUrl(id: string): string {
  return `/api/assets/${id.split('/').map(encodeURIComponent).join('/')}`;
}

function candidatesFor(
  use: SceneAssetUse,
  caption: string,
  keyTerms: string[],
): AssetChoiceCandidate[] {
  return matchAssetImages(
    { icon: use.icon, label: use.label, narration: caption, keyTerms },
    3,
  ).map((match) => {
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
  });
}

/**
 * Pair each recorded artwork tile of a scene with the place it was attached.
 * Labels normally match exactly; a mismatch falls back to visit order so a tile
 * is never silently dropped from the confirmation screen.
 */
function slotsForScene(
  scene: SceneInstruction,
  uses: Array<{ use: SceneAssetUse; useIndex: number }>,
  analysis?: ContentAnalysis,
): ApprovalSlot[] {
  const caption = sceneCaption(scene);
  const sites = sitesForScene(scene);
  const keyTerms = [
    ...(scene.keyTerms ?? []),
    ...(analysis?.keyTerms ?? []).flatMap((term) => [
      term.term,
      ...term.synonyms,
      ...(term.visualCandidates ?? []),
    ]),
  ].filter(Boolean);
  const remaining = [...sites];
  const slots: ApprovalSlot[] = [];

  for (const { use, useIndex } of uses) {
    const wanted = normalize(use.label);
    const matchedIndex = remaining.findIndex((site) => normalize(site.label) === wanted);
    const site = matchedIndex >= 0 ? remaining.splice(matchedIndex, 1)[0] : remaining.shift();
    if (!site) continue;

    slots.push({
      key: `${scene.id}:${site.childIndex}:${site.kind}:${site.index ?? site.side ?? ''}`,
      word: use.label,
      label: use.label,
      icon: use.icon,
      why: caption
        ? `Illustrates “${use.label}” in “${caption.length > 140 ? `${caption.slice(0, 137)}…` : caption}”`
        : `Illustrates “${use.label}” in this scene.`,
      candidates: candidatesFor(use, caption, keyTerms),
      autoAssetId: use.asset,
      target: {
        childIndex: site.childIndex,
        kind: site.kind,
        ...(typeof site.index === 'number' ? { index: site.index } : {}),
        ...(site.side ? { side: site.side } : {}),
      },
      useIndex,
    });
  }
  return slots;
}

export function buildApprovalDoc(options: {
  storyboard: StoryboardPlan;
  uses: SceneAssetUse[];
  analysis?: ContentAnalysis;
  durationMs: number;
  subtitleSource: string;
  audioPath: string;
}): ApprovalDoc {
  const usesByScene = new Map<number, Array<{ use: SceneAssetUse; useIndex: number }>>();
  options.uses.forEach((use, useIndex) => {
    const list = usesByScene.get(use.sceneIndex);
    if (list) list.push({ use, useIndex });
    else usesByScene.set(use.sceneIndex, [{ use, useIndex }]);
  });

  const scenes: ApprovalScene[] = options.storyboard.scenes.map((scene, sceneIndex) => ({
    sceneId: scene.id,
    caption: sceneCaption(scene),
    slots: slotsForScene(scene, usesByScene.get(sceneIndex) ?? [], options.analysis),
  }));

  return {
    status: 'awaiting',
    createdAt: new Date().toISOString(),
    durationMs: options.durationMs,
    subtitleSource: options.subtitleSource,
    audioPath: options.audioPath,
    scenes,
    uses: options.uses,
    picks: [],
  };
}

export function saveApproval(jobId: string, doc: ApprovalDoc): void {
  fs.mkdirSync(jobFiles.dir(jobId), { recursive: true });
  fs.writeFileSync(jobFiles.assetApproval(jobId), JSON.stringify(doc, null, 2), 'utf-8');
}

export function loadApproval(jobId: string): ApprovalDoc | null {
  try {
    const raw = fs.readFileSync(jobFiles.assetApproval(jobId), 'utf-8');
    const parsed = JSON.parse(raw) as ApprovalDoc;
    return parsed && Array.isArray(parsed.scenes) ? parsed : null;
  } catch {
    return null;
  }
}

/** Every slot must have exactly one choice; empty picks are not a shortcut. */
export function validateJobPicks(
  doc: ApprovalDoc,
  picks: JobAssetPick[],
): { ok: true } | { ok: false; code: string; message: string } {
  const expected = new Set(doc.scenes.flatMap((scene) => scene.slots.map((slot) => slot.key)));
  const seen = new Set<string>();
  for (const pick of picks) {
    if (!expected.has(pick.key)) {
      return { ok: false, code: 'UNKNOWN_ASSET_SLOT', message: `Unknown artwork slot: ${pick.key}` };
    }
    if (seen.has(pick.key)) {
      return { ok: false, code: 'DUPLICATE_ASSET_SLOT', message: `Duplicate artwork slot: ${pick.key}` };
    }
    seen.add(pick.key);
    if (pick.assetId !== null && !resolveAssetById(pick.assetId)) {
      return { ok: false, code: 'INVALID_ASSET', message: `Unknown artwork: ${pick.assetId}` };
    }
  }
  const missing = [...expected].filter((key) => !seen.has(key));
  if (missing.length > 0) {
    return {
      ok: false,
      code: 'INCOMPLETE_ASSET_CHOICES',
      message: `Still unconfirmed: ${missing.length} artwork slot(s)`,
    };
  }
  return { ok: true };
}

function applyToTarget(
  child: SceneChild,
  target: AssetSlotTarget,
  image: { dataUrl: string; source: 'downloaded' | 'library' } | null,
  label: string,
): SceneChild {
  const withImage = (record: Record<string, unknown>): Record<string, unknown> => {
    const next: Record<string, unknown> = { ...record };
    if (image) {
      next['image'] = image.dataUrl;
      next['imageAlt'] = label;
      next['imageSource'] = image.source;
    } else {
      delete next['image'];
      delete next['imageAlt'];
      delete next['imageSource'];
    }
    return next;
  };

  if (target.kind === 'item' || target.kind === 'step' || target.kind === 'event') {
    const field = target.kind === 'item' ? 'items' : target.kind === 'step' ? 'steps' : 'events';
    const list = child.props[field];
    if (!Array.isArray(list) || typeof target.index !== 'number') return child;
    const next = [...list];
    const current = next[target.index];
    if (!isRecord(current)) return child;
    next[target.index] = withImage(current);
    return { ...child, props: { ...child.props, [field]: next } };
  }

  if (target.kind === 'side' && target.side) {
    const pane = child.props[target.side];
    if (!isRecord(pane)) return child;
    return { ...child, props: { ...child.props, [target.side]: withImage(pane) } };
  }

  return { ...child, props: withImage(child.props) };
}

/**
 * Attach the confirmed pictures to the frozen storyboard. A built-in choice
 * removes any previously attached file, so the glyph is what actually renders.
 */
export function applyApprovedPicks(
  storyboard: StoryboardPlan,
  doc: ApprovalDoc,
): { storyboard: StoryboardPlan; uses: SceneAssetUse[] } {
  const picks = new Map(doc.picks.map((pick) => [pick.key, pick.assetId]));
  const uses = doc.uses.map((use) => ({ ...use }));
  const scenesById = new Map(doc.scenes.map((scene) => [scene.sceneId, scene]));

  const scenes = storyboard.scenes.map((scene) => {
    const approvalScene = scenesById.get(scene.id);
    if (!approvalScene) return scene;

    const children = [...(scene.children ?? [])];
    for (const slot of approvalScene.slots) {
      if (!picks.has(slot.key)) continue;
      const assetId = picks.get(slot.key) ?? null;
      const match = assetId ? resolveAssetById(assetId) : null;
      if (assetId && !match) continue;

      const child = children[slot.target.childIndex];
      if (!child) continue;
      children[slot.target.childIndex] = applyToTarget(
        child,
        slot.target,
        match ? { dataUrl: match.dataUrl, source: assetSource(match.id) } : null,
        slot.label,
      );

      const use = uses[slot.useIndex];
      if (use) {
        use.asset = assetId;
        use.source =
          assetId?.startsWith('user-uploads/')
            ? 'user'
            : match
              ? assetSource(match.id)
              : 'builtin';
        delete use.candidate;
        delete use.reason;
        delete use.tried;
      }
    }

    return { ...scene, children };
  });

  return { storyboard: { ...storyboard, scenes }, uses };
}

/** All slots of the job, flattened — one key per picture the video needs. */
export function approvalSlotCount(doc: ApprovalDoc): number {
  return doc.scenes.reduce((total, scene) => total + scene.slots.length, 0);
}

/** The options shape the confirmation board renders. */
export function toJobAssetOptions(doc: ApprovalDoc): {
  scenes: ScriptSceneAssets[];
  picks: JobAssetPick[];
  confirmed: boolean;
} {
  return {
    scenes: doc.scenes.map((scene) => ({
      sceneId: scene.sceneId,
      caption: scene.caption,
      slots: scene.slots,
    })),
    picks: doc.picks,
    confirmed: doc.status === 'confirmed',
  };
}
