import { getDb } from '../db/db.js';
import { ttsService } from '../services/tts.service.js';
import { subtitleService } from '../services/subtitle.service.js';
import { storyboardService } from '../services/storyboard.service.js';
import { applyPinnedArtwork, attachSceneArtwork, type SceneAssetUse } from '../services/storyboard.visuals.js';
import {
  inspectJobArtifacts,
  isReusedStage,
  resolveResumeStage,
  PIPELINE_STAGES,
} from '../services/job.resume.js';
import { scriptAssetPicksService } from '../services/script.asset.picks.js';
import { collectJobArtwork } from '../services/job.artwork.js';
import {
  applyApprovedPicks,
  buildApprovalDoc,
  loadApproval,
  saveApproval,
} from '../services/job.asset.approval.js';
import { renderService } from '../services/render.service.js';
import { qualityService } from '../services/quality.service.js';
import { assetDiscovery, compactQuery, isPartTerm } from '../services/asset.discovery.js';
import { buildStyleProfile } from '../services/asset.engine/style.js';
import { buildStoryboardRequirements } from '../services/asset.engine/requirements.js';
import { buildAttributionReport } from '../services/asset.engine/licenses.js';
import { contentAnalysisService } from '../services/content.analysis.js';
import { validateVideo } from '../services/content.validation.js';
import { resetAssetCache } from '../services/asset.library.js';
import { userAssetService } from '../services/user.asset.service.js';
import { ensureJobDir, jobFiles } from '../services/job.files.js';
import { config } from '../config.js';
import { logError, logInfo, logStep, logSuccess, logWarn } from '../logger.js';
import fs from 'fs';
import {
  ASPECT_RATIOS,
  ContentAnalysisSchema,
  StoryboardPlanSchema,
  VOICES,
  defaultVoiceFor,
  languageName,
  normalizeLanguage,
  resolveTtsVoice,
  type ContentAnalysis,
  type JobResumeStage,
  type StoryboardPlan,
  type SubtitleEntry,
  type VideoConfig,
} from '@edumotion/shared';

const POLL_INTERVAL_MS = 2000;
/** How long a job waits for the user to confirm every picture before rendering
 * with the automatic matches. */
const ASSET_APPROVAL_TIMEOUT_MS = 30 * 60 * 1000;
const ASSET_APPROVAL_POLL_MS = 1500;
let workerTimer: ReturnType<typeof setTimeout> | null = null;
let isProcessing = false;

interface JobRow {
  id: string;
  project_id: string;
  script_id: string;
  config_json: string;
  retry_count: number;
  status: string;
  /** Stage the caller asked to resume from; null means "auto". */
  resume_from?: string | null;
}

interface ScriptRow {
  content: string;
}

/** Statuses a running pipeline step must never overwrite. */
const TERMINAL_JOB_STATUSES = new Set(['completed', 'failed', 'cancelled']);

function jobStatus(jobId: string): string | undefined {
  const row = getDb()
    .prepare('SELECT status FROM jobs WHERE id = ?')
    .get(jobId) as { status?: string } | undefined;
  return row?.status;
}

function jobIsCancelled(jobId: string): boolean {
  return jobStatus(jobId) === 'cancelled';
}

/** Stop a long pipeline cleanly when the user cancelled it meanwhile. */
function stopIfCancelled(jobId: string, stage: string): boolean {
  if (!jobIsCancelled(jobId)) return false;
  logWarn('Worker', `Job ${jobId} cancelled during ${stage}; stopping without re-queueing`);
  return true;
}

export function updateJob(
  jobId: string,
  status: string,
  progress: number,
  step: string,
  error?: string,
): void {
  const db = getDb();
  const current = jobStatus(jobId);
  if (!current) return;

  // Progress updates used to resurrect a job the user had just cancelled, which
  // put a finished/cancelled job back into the queue. A terminal job may only
  // be updated to another terminal state; a cancelled job never moves again.
  if (TERMINAL_JOB_STATUSES.has(current) && !TERMINAL_JOB_STATUSES.has(status)) {
    return;
  }
  if (current === 'cancelled' && status !== 'cancelled') return;

  db.prepare(`
    UPDATE jobs
    SET status = ?, progress = ?, current_step = ?, error = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(status, progress, step, error ?? null, jobId);
}

/** Persist scene render progress so the UI can show "scene 3 / 8". */
function updateSceneProgress(jobId: string, completed: number, total: number): void {
  getDb().prepare(`
    UPDATE jobs
    SET scenes_completed = ?, scenes_total = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(completed, total, jobId);
}

async function processJob(job: JobRow): Promise<void> {
  const db = getDb();
  const videoConfig = JSON.parse(job.config_json) as VideoConfig;

  updateJob(job.id, 'processing', 5, 'generating_audio');
  logStep('Worker', `Job ${job.id} picked up`, '🚀');

  // 1. Get script content
  const scriptRow = db
    .prepare('SELECT content FROM scripts WHERE id = ?')
    .get(job.script_id) as ScriptRow | undefined;

  if (!scriptRow) throw new Error(`Script not found for job ${job.id}`);

  const script = scriptRow.content;

  // Resume support. A requeued job starts at the stage the caller asked for, or
  // at the earliest stage whose artifact is missing, and reuses every artifact
  // before it from output/<jobId>/ instead of regenerating the audio, the
  // analysis or the storyboard.
  const artifacts = inspectJobArtifacts(job.id);
  const startStage = resolveResumeStage(
    (job.resume_from as JobResumeStage | null | undefined) ?? 'auto',
    artifacts,
  );
  if (startStage !== 'audio') {
    const reused = PIPELINE_STAGES.slice(0, PIPELINE_STAGES.indexOf(startStage));
    logStep(
      'Worker',
      `Job ${job.id} resuming from ${startStage} (reusing: ${reused.join(', ')})`,
      '⏩',
    );
  }

  // 2. Generate TTS audio. Everything for this job is written to
  // output/<jobId>/, so audio, subtitles, report and video stay together.
  ensureJobDir(job.id);
  const audioPath = jobFiles.audio(job.id);
  logStep('Worker', `Job ${job.id} [1/8] audio synthesis (${script.length} chars)`, '🎙️');
  // The per-video voice wins over the server default, and preset ids from the
  // UI ('en-US-male-1') are translated into the engine's own voice name. A voice
  // from another language is replaced: an English speaker reading Marathi
  // produces unusable audio, and jobs created through the API may not send one.
  const requestedVoice = videoConfig.voice && VOICES[videoConfig.voice]?.lang === normalizeLanguage(videoConfig.language)
    ? videoConfig.voice
    : defaultVoiceFor(videoConfig.language);
  const ttsVoice = resolveTtsVoice(requestedVoice);
  logInfo(
    'Worker',
    `Job ${job.id} voice: ${requestedVoice} (${languageName(videoConfig.language)}) -> ${ttsVoice.voice}`,
  );
  let finalAudioPath = audioPath;
  let durationMs: number;
  let subtitles: SubtitleEntry[];
  let subtitleSource: 'measured' | 'estimated' = 'measured';

  if (startStage !== 'audio' && artifacts.audio && artifacts.subtitles) {
    // Resume: the narration and its measured caption timings are already on
    // disk. The last cue end is the audio length the framing was based on.
    subtitles = JSON.parse(
      fs.readFileSync(jobFiles.subtitlesJson(job.id), 'utf-8'),
    ) as SubtitleEntry[];
    durationMs = subtitles.reduce((end, cue) => Math.max(end, cue.endMs), 0);
    logSuccess(
      'Worker',
      `Job ${job.id} resume: reusing ${(durationMs / 1000).toFixed(1)}s of audio and ${subtitles.length} caption(s)`,
    );
    updateJob(job.id, 'processing', 20, 'aligning_subtitles');
  } else {
    const synthesized = await ttsService.synthesize(
      script,
      ttsVoice.voice,
      audioPath,
      ttsVoice.engine,
    );
    finalAudioPath = synthesized.audioPath;
    durationMs = synthesized.durationMs;
    const measuredSubtitles = synthesized.subtitles;
    logSuccess('Worker', `Job ${job.id} audio ready (${(durationMs / 1000).toFixed(1)}s)`);
    logStep('Worker', `Job ${job.id} [2/8] subtitle alignment`, '📝');

    updateJob(job.id, 'processing', 20, 'aligning_subtitles');

    // 3. Generate subtitles
    // edge-tts reports real word boundaries; only estimate from the audio length
    // when the engine cannot provide them (e.g. espeak).
    subtitleSource =
      measuredSubtitles && measuredSubtitles.length > 0 ? 'measured' : 'estimated';
    const subtitleCues = measuredSubtitles && measuredSubtitles.length > 0
      // edge-tts reports one cue per word; group them into readable phrases while
      // keeping the per-word timings for caption highlighting.
      ? subtitleService.groupWordCues(measuredSubtitles)
      : subtitleService.generateSubtitles(script, durationMs);
    // Split sentence-level or very long cues into readable phrases before they
    // are clipped to scenes. Without this a 19-word Marathi sentence stays on
    // screen for 12 seconds, and a scene boundary can reduce it to one word.
    const readableCues = subtitleService.splitLongCues(subtitleCues);
    // Some engines emit phrase cues whose timestamps overlap by a few frames.
    // Resolve that before writing SRT or injecting scene captions.
    subtitles = subtitleService.normalizeCueTimeline(readableCues);
    logSuccess(
      'Subtitles',
      `Job ${job.id}: ${subtitles.length} cue(s) from ${subtitleSource} timings`,
    );
    const srtPath = jobFiles.subtitlesSrt(job.id);
    const jsonSubPath = jobFiles.subtitlesJson(job.id);
    subtitleService.writeSrt(subtitles, srtPath);
    subtitleService.writeJson(subtitles, jsonSubPath);
  }
  if (stopIfCancelled(job.id, 'audio synthesis')) return;

  // 3b. Understand the approved narration. This is the single source of truth
  // for the storyboard, so a topic guess from the project title cannot leak a
  // wrong domain into the visuals. Research is best-effort and never blocks.
  let contentAnalysis: ContentAnalysis;
  if (isReusedStage(startStage, 'analysis') && artifacts.analysis) {
    contentAnalysis = ContentAnalysisSchema.parse(
      JSON.parse(fs.readFileSync(jobFiles.contentAnalysis(job.id), 'utf-8')),
    );
    updateJob(job.id, 'processing', 22, 'analyzing_content');
    logSuccess('Content', `Job ${job.id} resume: reusing the saved content analysis`);
  } else {
    updateJob(job.id, 'processing', 22, 'analyzing_content');
    logStep('Worker', `Job ${job.id} [3/8] content analysis`, '🧠');
    contentAnalysis = await contentAnalysisService.analyze({
      script,
      jobId: job.id,
      research: true,
    });
    logSuccess(
      'Content',
      `Job ${job.id}: ${contentAnalysis.domain}, ${contentAnalysis.keyTerms.length} key term(s), ` +
        `${contentAnalysis.claims.filter((claim) => claim.status === 'supported').length}/` +
        `${contentAnalysis.claims.length} claim(s) supported`,
    );
  }
  if (stopIfCancelled(job.id, 'content analysis')) return;

  updateJob(job.id, 'processing', 30, 'planning_storyboard');

  // 4. Plan storyboard
  let storyboard: StoryboardPlan;
  let assetUses: SceneAssetUse[] = [];
  const reuseStoryboard = isReusedStage(startStage, 'storyboard') && artifacts.storyboard;
  if (reuseStoryboard) {
    storyboard = StoryboardPlanSchema.parse(
      JSON.parse(fs.readFileSync(jobFiles.storyboard(job.id), 'utf-8')),
    );
    const savedAssets = db.prepare('SELECT assets_json FROM jobs WHERE id = ?').get(job.id) as
      | { assets_json?: string | null }
      | undefined;
    if (savedAssets?.assets_json) {
      try {
        assetUses = JSON.parse(savedAssets.assets_json) as SceneAssetUse[];
      } catch {
        assetUses = [];
      }
    }
    logSuccess(
      'Storyboard',
      `Job ${job.id} resume: reusing ${storyboard.scenes.length} planned scene(s) / ${storyboard.totalFrames} frame(s)`,
    );
  } else {
    logStep('Worker', `Job ${job.id} [4/8] storyboard planning (LLM)`, '🗂️');
    const planned = await storyboardService.planStoryboard(
      job.id,
      script,
      videoConfig,
      durationMs,
      subtitles,
      contentAnalysis,
    );
    storyboard = planned.storyboard;
    logSuccess(
      'Storyboard',
      `Job ${job.id}: planned ${storyboard.scenes.length} scene(s) / ${storyboard.totalFrames} frame(s)`,
    );
  }
  if (stopIfCancelled(job.id, 'storyboard planning')) return;

  // 4b–4d only run when the storyboard was just planned. On resume the saved
  // storyboard already carries its artwork, and the confirmation board still
  // holds every slot and the user's picks.
  const styleProfile = buildStyleProfile({
    animationTheme: videoConfig.animationTheme,
    analysis: contentAnalysis,
  });
  let discoveryQueries: string[] = [];
  let userAssets: Awaited<ReturnType<typeof userAssetService.loadForJob>> = [];
  if (!reuseStoryboard) {
  // 4b. Optional images uploaded by the user on Review Script. Analyze them
  // once, then let the scene matcher attach only the ones whose caption or
  // keywords explain that specific scene. The data URLs are inlined for the
  // renderer, so no network or source path is needed at render time.
  updateJob(job.id, 'processing', 33, 'analyzing_user_assets');
  userAssets = await userAssetService.loadForJob(job.script_id);
  if (userAssets.length > 0) {
    logInfo(
      'Assets',
      `Job ${job.id}: ${userAssets.length} user image(s), ` +
        `${userAssets.filter((asset) => asset.keywords.length > 0).length} with metadata`,
    );
  }

  // 4c. The storyboard now names what each scene needs. Discover artwork from
  // those scene-specific queries, then re-attach only verified matches. This is
  // deliberately after planning: a whole-script keyword list used to download
  // generic icons that had nothing to do with the scene.
  updateJob(job.id, 'processing', 34, 'discovering_scene_assets');
  logInfo('Assets', `Job ${job.id} visual style: ${styleProfile.style} — ${styleProfile.rationale}`);

  // The video's own subject anchors part words such as "faces" and "edges" to
  // what they are parts of, so the search names "cube faces" rather than the
  // human faces and platform edges those words find on their own.
  const assetAnchor = storyboard.scenes
    .flatMap((scene) => scene.keyTerms ?? [])
    .map((term) => term.trim().toLowerCase())
    .find((term) => term.length > 1 && !isPartTerm(term)) ?? '';
  if (assetAnchor) logInfo('Assets', `Job ${job.id}: scene searches anchored on "${assetAnchor}"`);

  // Each scene is turned into an explicit visual requirement (concept, forms,
  // several queries, preferred formats) from its own words — no topic tables.
  const storyboardRequirements = buildStoryboardRequirements(storyboard.scenes, {
    anchor: assetAnchor,
    style: styleProfile,
    limit: 2,
  });
  const sceneQueriesBase = storyboardRequirements.queries;
  // The content analysis already named concrete drawable visuals per key term
  // (visualCandidates). Fold them into the discovery queries so searches use
  // "leaf with sunlight rays" instead of the scene caption.
  const visualCandidateQueries = (contentAnalysis.keyTerms ?? [])
    .flatMap((term) => term.visualCandidates ?? [])
    .map((candidate) => compactQuery(String(candidate)))
    .filter((candidate) => candidate && candidate.length >= 3);
  const sceneQueries = [...new Set([...sceneQueriesBase, ...visualCandidateQueries])];
  try {
    fs.mkdirSync(jobFiles.dir(job.id), { recursive: true });
    fs.writeFileSync(
      jobFiles.visualRequirements(job.id),
      JSON.stringify(
        {
          createdAt: new Date().toISOString(),
          style: styleProfile,
          scenes: storyboardRequirements.requirements,
        },
        null,
        2,
      ),
      'utf-8',
    );
  } catch (err) {
    logWarn(
      'Assets',
      `Job ${job.id}: could not write visual requirements: ` +
        (err instanceof Error ? err.message : String(err)),
    );
  }

  logStep('Worker', `Job ${job.id} [5/8] scene artwork discovery (${sceneQueries.length} queries)`, '🖼️');
  logInfo(
    'Assets',
    `Job ${job.id} queries: ${sceneQueries.map((query) => `"${query}"`).join(', ')}`,
  );
  const sceneDiscovery = await assetDiscovery.ensureAssetsForQueries(
    sceneQueries,
    Math.min(18, Math.max(6, storyboard.scenes.length * 2)),
    {
      style: styleProfile,
      assetTypes: storyboardRequirements.assetTypes,
      preferredFormats: styleProfile.preferredFormats,
    },
  );
  if (sceneDiscovery.errors.length > 0) {
    logWarn('Assets', `Job ${job.id}: discovery had ${sceneDiscovery.errors.length} error(s)`);
  }
  discoveryQueries = sceneDiscovery.queries;
  resetAssetCache();
  const attached = await attachSceneArtwork(storyboard, contentAnalysis, userAssets);

  // 4d. Artwork the user picked on Review Script wins over the automatic match:
  // the pick was made for the exact word the scene explains. Picks are matched
  // by tile label, caption word and icon, because the storyboard's label and the
  // picker's word are not always spelled the same.
  const pins = scriptAssetPicksService.resolvedPins(job.script_id);
  const pinned = applyPinnedArtwork(attached.storyboard, pins);
  if (pinned.uses.length > 0) {
    logSuccess(
      'Assets',
      `Job ${job.id}: applied ${pinned.uses.length} chosen artwork pick(s)`,
    );
  }
  storyboard = pinned.storyboard;
  assetUses = [...attached.assetUses, ...pinned.uses];
  }
  logSuccess('Assets', `Job ${job.id}: ${assetUses.length} visual(s) attached`);
  if (stopIfCancelled(job.id, 'artwork discovery')) return;

  const usedUserAssetIds = new Set(
    assetUses
      .filter((use) => use.source === 'user' && use.asset)
      .map((use) => use.asset!.replace(/^user\//, '')),
  );
  try {
    fs.writeFileSync(
      jobFiles.userAssets(job.id),
      JSON.stringify(
        {
          uploaded: userAssets.map((asset) => ({
            id: asset.id,
            fileName: asset.fileName,
            caption: asset.caption,
            keywords: asset.keywords,
            used: usedUserAssetIds.has(asset.id),
          })),
          unused: userAssets
            .filter((asset) => !usedUserAssetIds.has(asset.id))
            .map((asset) => asset.id),
        },
        null,
        2,
      ),
      'utf-8',
    );
  } catch (err) {
    logWarn(
      'Assets',
      `Job ${job.id}: could not write the user asset manifest: ` +
        (err instanceof Error ? err.message : String(err)),
    );
  }

  // Keep the artwork itself inside the job folder: copies of what was used and
  // of what the verifier rejected, so the video, its source pictures and the
  // audit move together and survive changes to the shared library.
  const jobArtwork = collectJobArtwork(assetUses, jobFiles.assetsDir(job.id));
  logInfo(
    'Assets',
    `Job ${job.id}: filed ${jobArtwork.accepted.length} accepted / ` +
      `${jobArtwork.rejected.length} rejected artwork file(s) in the job folder` +
      (jobArtwork.missing.length > 0
        ? ` (${jobArtwork.missing.length} source file(s) missing)`
        : ''),
  );

  // Persist the scene/asset audit for the render page and later verification.
  const selectedAssetIds = new Set(
    assetUses.map((use) => use.asset).filter((asset): asset is string => Boolean(asset)),
  );
  const downloadedManifest = assetDiscovery.getManifest().filter(
    (entry) =>
      selectedAssetIds.has(entry.relativePath) || discoveryQueries.includes(entry.query),
  );
  try {
    fs.mkdirSync(jobFiles.dir(job.id), { recursive: true });
    fs.writeFileSync(
      jobFiles.assetsManifest(job.id),
      JSON.stringify(
        {
          createdAt: new Date().toISOString(),
          queries: discoveryQueries,
          downloaded: downloadedManifest,
          selections: assetUses,
          accepted: jobArtwork.accepted,
          rejected: jobArtwork.rejected,
          missing: jobArtwork.missing,
        },
        null,
        2,
      ),
      'utf-8',
    );
  } catch (err) {
    logWarn(
      'Assets',
      `Job ${job.id}: could not write the asset manifest: ` +
        (err instanceof Error ? err.message : String(err)),
    );
  }

  // 4e. The storyboard is now frozen: every scene tile exists, so this is the
  // first point where the user can be shown the real pictures. Publish one slot
  // per tile (with three candidates and the built-in glyph) and wait for the
  // confirmation before any render work starts.
  let approvalOutcome: 'confirmed' | 'cancelled' | 'timeout' = 'timeout';
  const savedApproval = loadApproval(job.id);
  if (reuseStoryboard && savedApproval) {
    // Resume: the board belongs to this exact frozen storyboard. Rebuilding it
    // would discard the user's picks and change every slot key.
    logStep(
      'Assets',
      `Job ${job.id} resume: reusing the saved artwork board (${savedApproval.status})`,
      '👀',
    );
    updateJob(job.id, 'awaiting_assets', 38, 'awaiting_asset_approval');
    approvalOutcome = savedApproval.status === 'confirmed'
      ? 'confirmed'
      : await waitForArtworkApproval(job.id);
  } else {
    const approval = buildApprovalDoc({
      storyboard,
      uses: assetUses,
      analysis: contentAnalysis,
      durationMs,
      subtitleSource,
      audioPath: finalAudioPath,
    });
    saveApproval(job.id, approval);
    db.prepare("UPDATE jobs SET assets_json = ?, updated_at = datetime('now') WHERE id = ?")
      .run(JSON.stringify(assetUses), job.id);
    const slotCount = approval.scenes.reduce((total, scene) => total + scene.slots.length, 0);
    updateJob(job.id, 'awaiting_assets', 38, 'awaiting_asset_approval');
    logStep(
      'Assets',
      `Job ${job.id}: ${slotCount} artwork slot(s) across ${approval.scenes.length} scene(s) waiting for confirmation`,
      '👀',
    );
    approvalOutcome = await waitForArtworkApproval(job.id);
  }
  if (approvalOutcome === 'cancelled') {
    logWarn('Assets', `Job ${job.id} cancelled while waiting for artwork approval`);
    return;
  }
  if (approvalOutcome === 'confirmed') {
    const confirmed = loadApproval(job.id);
    if (confirmed?.status === 'confirmed') {
      const applied = applyApprovedPicks(storyboard, confirmed);
      storyboard = applied.storyboard;
      assetUses = applied.uses;
      logSuccess(
        'Assets',
        `Job ${job.id}: user confirmed ${confirmed.picks.length} artwork choice(s)`,
      );
    }
  } else {
    logWarn(
      'Assets',
      `Job ${job.id}: no artwork confirmation after ${Math.round(ASSET_APPROVAL_TIMEOUT_MS / 60000)} min; rendering the automatic matches`,
    );
  }

  // Licence and attribution record for exactly the files that will render. This
  // is written after the user's confirmation because a confirmed replacement
  // changes which source files the video actually contains.
  const attributionRecords = assetDiscovery.getAttribution(
    assetUses
      .filter((use) => use.source === 'downloaded' && use.asset)
      .map((use) => use.asset as string),
  );
  try {
    fs.mkdirSync(jobFiles.dir(job.id), { recursive: true });
    fs.writeFileSync(
      jobFiles.attribution(job.id),
      JSON.stringify(
        { createdAt: new Date().toISOString(), style: styleProfile, assets: attributionRecords },
        null,
        2,
      ),
      'utf-8',
    );
    fs.writeFileSync(jobFiles.attributionText(job.id), buildAttributionReport(attributionRecords), 'utf-8');
    logInfo(
      'Assets',
      `Job ${job.id}: ${attributionRecords.length} attribution record(s) -> ` +
        'attribution.json + CREDITS.txt',
    );
  } catch (err) {
    logWarn(
      'Assets',
      `Job ${job.id}: could not write the attribution report: ` +
        (err instanceof Error ? err.message : String(err)),
    );
  }

  // The confirmed set may include files the automatic pass never used, so file
  // the artwork again and refresh the audit the render page shows.
  collectJobArtwork(assetUses, jobFiles.assetsDir(job.id));
  db.prepare("UPDATE jobs SET assets_json = ?, updated_at = datetime('now') WHERE id = ?")
    .run(JSON.stringify(assetUses), job.id);
  updateJob(job.id, 'processing', 38, 'applying_asset_choices');

  // 4c. Semantic and structural validation before any expensive render work.
  if (stopIfCancelled(job.id, 'artwork confirmation')) return;
  updateJob(job.id, 'processing', 39, 'validating_storyboard');
  logStep('Worker', `Job ${job.id} [6/8] validating storyboard`, '🧪');
  const validation = validateVideo({
    storyboard,
    script,
    analysis: contentAnalysis,
    config: videoConfig,
    audioDurationMs: durationMs,
  });
  try {
    fs.mkdirSync(jobFiles.dir(job.id), { recursive: true });
    fs.writeFileSync(
      jobFiles.validationReport(job.id),
      JSON.stringify(validation, null, 2),
      'utf-8',
    );
    fs.writeFileSync(
      jobFiles.subtitleReport(job.id),
      JSON.stringify(
        {
          source: subtitleSource,
          totalCues: subtitles.length,
          scenes: storyboard.scenes.map((scene) => ({
            sceneId: scene.id,
            cues: (scene.children ?? [])
              .filter((child) => child.component === 'Subtitle')
              .flatMap((child) => (Array.isArray(child.props['entries']) ? child.props['entries'] : [])),
          })),
        },
        null,
        2,
      ),
      'utf-8',
    );
  } catch (err) {
    logWarn(
      'Validation',
      `Job ${job.id}: could not write validation reports: ` +
        (err instanceof Error ? err.message : String(err)),
    );
  }

  for (const warning of validation.warnings.slice(0, 8)) {
    logWarn('Validation', `${warning.sceneId ?? 'job'}: ${warning.message}`);
  }
  if (!validation.passed) {
    const first = validation.blocking.slice(0, 3).map((issue) => issue.message).join(' | ');
    updateJob(
      job.id,
      'failed',
      0,
      'validation_failed',
      `Semantic validation failed: ${first} (report: ${jobFiles.validationReport(job.id)})`,
    );
    logError('Validation', `Job ${job.id} blocked: ${first}`);
    return;
  }
  logSuccess(
    'Validation',
    `Job ${job.id} passed with ${validation.warnings.length} warning(s)`,
  );

  // Persist scenes to DB — replace any scenes left by a previous attempt so a
  // shorter retry storyboard cannot leave stale scenes behind.
  logStep('Worker', `Job ${job.id}: persisting ${storyboard.scenes.length} scene(s)`, '💾');
  db.prepare('DELETE FROM scenes WHERE job_id = ?').run(job.id);
  const insertScene = db.prepare(
    'INSERT INTO scenes (id, job_id, scene_index, instruction_json) VALUES (?, ?, ?, ?)',
  );
  const insertAllScenes = db.transaction(() => {
    storyboard.scenes.forEach((scene, i) => {
      insertScene.run(`${job.id}-scene-${i}`, job.id, i, JSON.stringify(scene));
    });
  });
  insertAllScenes();

  // Persist which artwork each scene took so the render page can show it while
  // the video is still being rendered.
  db.prepare("UPDATE jobs SET assets_json = ?, updated_at = datetime('now') WHERE id = ?")
    .run(JSON.stringify(assetUses), job.id);
  logInfo(
    'Assets',
    `Job ${job.id} artwork: ${assetUses.filter((use) => use.source === 'downloaded').length} downloaded, ` +
      `${assetUses.filter((use) => use.source === 'library').length} local, ` +
      `${assetUses.filter((use) => use.source === 'builtin').length} built-in glyph(s)`,
  );
  logSuccess(
    'Worker',
    `Job ${job.id} storyboard ready: ${storyboard.scenes.length} scenes, ${storyboard.totalFrames} frames`,
  );

  // Seed scene counters before rendering so the UI can show 0 / N immediately.
  updateSceneProgress(job.id, 0, storyboard.scenes.length);

  updateJob(job.id, 'processing', 40, 'rendering');

  // 5. Check for cancellation before heavy render
  if (stopIfCancelled(job.id, 'the pre-render checks')) return;

  // 6. Render video
  logStep(
    'Worker',
    `Job ${job.id} [7/8] rendering ${storyboard.scenes.length} scenes (${storyboard.totalFrames} frames)`,
    '🎥',
  );
  const result = await renderService.renderVideo(
    job.id,
    storyboard,
    finalAudioPath,
    videoConfig,
    (pct) => {
      // Map render progress (0-100) to job progress (40-95)
      const jobPct = 40 + Math.round(pct * 0.55);
      updateJob(job.id, 'processing', jobPct, 'rendering');
    },
    ({ completed, total }) => {
      updateSceneProgress(job.id, completed, total);
    },
  );

  logSuccess(
    'Render',
    `Job ${job.id}: MP4 ready ${result.videoPath} ` +
      `(${(result.sizeBytes / 1024 / 1024).toFixed(1)} MB, ${result.durationSec.toFixed(1)}s)`,
  );
  // The render cannot be aborted mid-frame, but a cancelled job must not publish
  // its output or update the job row any further.
  if (stopIfCancelled(job.id, 'rendering')) return;

  // 7. Quality control on the actual MP4 before the job may be called complete.
  updateJob(job.id, 'processing', 88, 'validating');
  logStep('Worker', `Job ${job.id} [8/8] quality inspection`, '📊');
  const dimensions = ASPECT_RATIOS[videoConfig.aspectRatio];
  const report = await qualityService.inspect({
    jobId: job.id,
    videoPath: result.videoPath,
    sceneTimesSec: storyboard.scenes.map(
      (scene) => ((scene.startFrame + scene.endFrame) / 2) / videoConfig.fps,
    ),
    storyboard,
    assetUses,
    expectedDurationSec: result.durationSec,
    expectedWidth: dimensions.width,
    expectedHeight: dimensions.height,
    expectedFps: videoConfig.fps,
    expectAudio: true,
  });

  const qualitySummary =
    `Job ${job.id}: ${report.durationSec?.toFixed(1) ?? '?'}s, ` +
    `${report.width ?? '?'}x${report.height ?? '?'}, ` +
    `${report.blackDurationSec.toFixed(1)}s black, ${report.frozenSegments} frozen -> ${report.reportPath}`;
  if (report.passed) logSuccess('Quality', qualitySummary);
  else logError('Quality', qualitySummary);
  for (const warning of report.warnings) {
    logWarn('Quality', `Job ${job.id}: ${warning}`);
  }

  const editorialSummary =
    `Job ${job.id}: ${report.editorial.blocking.length} blocking, ` +
    `${report.editorial.warnings.length} warning(s), ` +
    `${report.editorial.assets.downloaded} downloaded / ${report.editorial.assets.user} user / ` +
    `${report.editorial.assets.builtin} built-in`;
  if (report.editorial.passed) logSuccess('Editorial', editorialSummary);
  else logError('Editorial', editorialSummary);
  for (const warning of report.editorial.warnings.slice(0, 8)) {
    logWarn('Editorial', warning);
  }
  for (const message of report.editorial.blocking.slice(0, 8)) {
    logError('Editorial', message);
  }

  if (!report.passed) {
    // A deterministic re-render would fail the same way, so this is terminal.
    const reasons = report.failures.length > 0
      ? report.failures
      : report.editorial.blocking;
    updateJob(
      job.id,
      'failed',
      0,
      'quality_failed',
      `Quality checks failed: ${reasons.join(' | ')} (report: ${report.reportPath})`,
    );
    logError('Quality', `Job ${job.id} rejected: ${reasons.join(' | ')}`);
    return;
  }

  if (stopIfCancelled(job.id, 'quality inspection')) return;
  updateJob(job.id, 'processing', 96, 'saving');
  logStep('Worker', `Job ${job.id}: saving video record`, '💾');

  // 8. Save video record to DB
  const videoId = `vid-${job.id}`;
  db.prepare(`
    INSERT INTO videos (id, job_id, file_path, duration_sec, size_bytes, thumbnail_path)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    videoId,
    job.id,
    result.videoPath,
    result.durationSec,
    result.sizeBytes,
    result.thumbnailPath,
  );

  updateJob(job.id, 'completed', 100, 'completed');
  logSuccess('Worker', `Job ${job.id} completed 🎉 — ${result.videoPath}`);
}

/**
 * Block until the artwork confirmation arrives, the job is cancelled, or the
 * wait times out. The worker is idle for this job's render slot on purpose: it
 * holds the completed storyboard and audio in memory rather than rebuilding them.
 */
async function waitForArtworkApproval(
  jobId: string,
): Promise<'confirmed' | 'cancelled' | 'timeout'> {
  const db = getDb();
  const deadline = Date.now() + ASSET_APPROVAL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const row = db.prepare('SELECT status FROM jobs WHERE id = ?').get(jobId) as
      | { status: string }
      | undefined;
    if (row?.status === 'cancelled') return 'cancelled';
    // A row that briefly cannot be read is not a cancellation. Treating it as
    // one abandoned a job mid-approval and left it in awaiting_assets with no
    // worker; the deadline below still bounds the wait.
    if (!row) {
      logWarn('Assets', `Job ${jobId}: job row unreadable while waiting for artwork; still waiting`);
    }
    if (loadApproval(jobId)?.status === 'confirmed') return 'confirmed';
    await new Promise((resolve) => setTimeout(resolve, ASSET_APPROVAL_POLL_MS));
  }
  return 'timeout';
}

async function runWorkerCycle(): Promise<void> {
  if (isProcessing) return;

  const db = getDb();
  const job = db.prepare(`
    SELECT id, project_id, script_id, config_json, retry_count, status, resume_from
    FROM jobs
    WHERE status = 'pending' AND retry_count <= ?
    ORDER BY created_at ASC
    LIMIT 1
  `).get(config.render.maxRetryCount) as JobRow | undefined;

  // Defensive: never re-run a job that is not pending (a lost filter here would
  // spin on the same job forever).
  if (!job || job.status !== 'pending') return;

  isProcessing = true;

  try {
    await processJob(job);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logError('Worker', `Job ${job.id} failed: ${message}`);

    // A cancelled job must stay cancelled, and a job that already has a saved
    // video must not be re-rendered just because a later bookkeeping step threw.
    const currentStatus = jobStatus(job.id);
    if (currentStatus === 'cancelled') {
      logWarn('Worker', `Job ${job.id} was cancelled; not re-queueing`);
      return;
    }
    if (currentStatus === 'completed') {
      logWarn('Worker', `Job ${job.id} is already completed; not re-queueing`);
      return;
    }
    const savedVideo = db
      .prepare('SELECT id FROM videos WHERE job_id = ?')
      .get(job.id) as { id?: string } | undefined;
    if (savedVideo) {
      updateJob(job.id, 'completed', 100, 'completed');
      logWarn(
        'Worker',
        `Job ${job.id} already has video ${savedVideo.id}; marked completed instead of re-queueing`,
      );
      return;
    }

    const retryCount = (job.retry_count ?? 0) + 1;
    const maxRetries = config.render.maxRetryCount;

    if (retryCount <= maxRetries) {
      db.prepare(`
        UPDATE jobs
        SET status = 'pending', retry_count = ?, error = ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(retryCount, message, job.id);
      logWarn('Worker', `Job ${job.id} re-queued (attempt ${retryCount}/${maxRetries})`);
    } else {
      updateJob(job.id, 'failed', 0, 'failed', message);
      renderService.cleanupTemp(job.id);
      logError('Worker', `Job ${job.id} permanently failed after ${maxRetries} retries`);
    }
  } finally {
    isProcessing = false;
  }
}

/**
 * Recover jobs left mid-flight by a previous process.
 *
 * A job that already has a saved video record is completed, never re-queued.
 * A job whose output MP4 exists but whose record is missing is marked failed
 * with an explicit reason instead of silently re-rendering the same work — the
 * user can still resume it deliberately. Only jobs with no output are requeued.
 */
export function reconcileInterruptedJobs(): {
  requeued: number;
  completed: number;
  failed: number;
} {
  const db = getDb();
  // The JSON store does not implement SQL `IN (...)`: such a query is parsed as
  // "no WHERE clause" and returns EVERY job. Filtering in code is deliberate —
  // the previous version re-queued completed videos on every backend restart.
  const allJobs = db.prepare('SELECT id, status FROM jobs').all() as Array<{
    id: string;
    status: string;
  }>;
  const stuck = allJobs.filter(
    (row) => row.status === 'processing' || row.status === 'awaiting_assets',
  );

  let requeued = 0;
  let completed = 0;
  let failed = 0;

  for (const row of stuck) {
    const savedVideo = db
      .prepare('SELECT id FROM videos WHERE job_id = ?')
      .get(row.id) as { id?: string } | undefined;
    if (savedVideo) {
      updateJob(row.id, 'completed', 100, 'completed');
      logWarn(
        'RenderWorker',
        `Job ${row.id} already has video ${savedVideo.id}; marked completed instead of re-queueing`,
      );
      completed++;
      continue;
    }

    const videoPath = jobFiles.video(row.id);
    if (fs.existsSync(videoPath)) {
      updateJob(
        row.id,
        'failed',
        0,
        'interrupted',
        `The backend restarted after an MP4 was written but before its video record was saved. ` +
          `The file is at ${videoPath}; resume the job to render it again.`,
      );
      logWarn(
        'RenderWorker',
        `Job ${row.id} left an MP4 without a video record; marked failed instead of re-queueing`,
      );
      failed++;
      continue;
    }

    updateJob(row.id, 'pending', 0, 'requeued');
    requeued++;
  }

  if (stuck.length > 0) {
    logWarn(
      'RenderWorker',
      `Queue recovery: ${requeued} re-queued, ${completed} completed, ${failed} failed (interrupted with output)`,
    );
  }

  return { requeued, completed, failed };
}

export function startRenderWorker(): void {
  logStep('RenderWorker', 'Starting job queue worker (poll interval: 2s)', '🚀');
  reconcileInterruptedJobs();

  const tick = (): void => {
    runWorkerCycle().catch((err) => {
      logError('Worker', 'Unexpected error in worker cycle', err);
    });
    workerTimer = setTimeout(tick, POLL_INTERVAL_MS);
  };

  workerTimer = setTimeout(tick, POLL_INTERVAL_MS);
}

export function stopRenderWorker(): void {
  if (workerTimer) {
    clearTimeout(workerTimer);
    workerTimer = null;
  }
  logInfo('RenderWorker', 'Worker stopped');
}
