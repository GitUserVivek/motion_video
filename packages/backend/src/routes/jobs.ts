import { Router } from 'express';
import { getDb } from '../db/db.js';
import type {
  JobResponse,
  JobAssetsResponse,
  ApiResponse,
  SceneAssetUsage,
} from '@edumotion/shared';
import { AppError } from '../middleware/errorHandler.js';
import { JobAssetPicksRequestSchema, JobResumeRequestSchema } from '@edumotion/shared';
import {
  loadApproval,
  saveApproval,
  toJobAssetOptions,
  validateJobPicks,
} from '../services/job.asset.approval.js';
import { logInfo, logWarn } from '../logger.js';
import { resolveAssetById, assetSource } from '../services/asset.library.js';

const router = Router();

interface JobRow {
  id: string;
  project_id: string;
  status: string;
  progress: number;
  current_step: string;
  error: string | null;
  created_at: string;
  updated_at: string;
  retry_count: number;
  scenes_completed?: number;
  scenes_total?: number;
  assets_json?: string | null;
}

interface VideoRow {
  id: string;
  job_id: string;
}

/**
 * The JSON store does not implement SQL aliases (`v.id AS video_id`), so the
 * join used to silently drop the video id: a completed job rendered with no
 * video in the UI. Look the record up by job_id instead.
 */
function videoIdsByJob(): Map<string, string> {
  const rows = getDb().prepare('SELECT * FROM videos').all() as VideoRow[];
  return new Map(rows.map((row) => [row.job_id, row.id]));
}

function videoIdForJob(jobId: string): string | undefined {
  const row = getDb()
    .prepare('SELECT * FROM videos WHERE job_id = ?')
    .get(jobId) as VideoRow | undefined;
  return row?.id;
}

function parseAssetUses(raw: string | null | undefined): SceneAssetUsage[] | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as SceneAssetUsage[]) : undefined;
  } catch {
    // A corrupt report must not break job polling.
    return undefined;
  }
}

/**
 * Attach the URL the UI previews each file from. Only real files get one: a
 * built-in glyph lives inside the renderer and has no image to fetch.
 */
function withPreviewUrls(assets: SceneAssetUsage[] | undefined): SceneAssetUsage[] {
  if (!assets) return [];
  return assets.map((use) => {
    if (!use.asset || use.source === 'builtin') return use;
    if (use.source === 'user' && use.asset.startsWith('user/')) {
      return {
        ...use,
        previewUrl: `/api/scripts/assets/${encodeURIComponent(use.asset.slice(5))}/preview`,
      };
    }
    const encoded = use.asset
      .split('/')
      .filter((segment) => segment.length > 0)
      .map((segment) => encodeURIComponent(segment))
      .join('/');
    return { ...use, previewUrl: `/api/assets/${encoded}` };
  });
}

function rowToResponse(row: JobRow, videoId?: string): JobResponse {
  return {
    jobId: row.id,
    status: row.status as JobResponse['status'],
    progress: row.progress,
    currentStep: row.current_step,
    error: row.error,
    videoId,
    scenesCompleted: typeof row.scenes_completed === 'number' ? row.scenes_completed : undefined,
    scenesTotal: typeof row.scenes_total === 'number' ? row.scenes_total : undefined,
    // The report itself is deliberately not part of the polled payload: it can
    // carry hundreds of URLs and only ever changes once per job.
    assetsAvailable: typeof row.assets_json === 'string' && row.assets_json.trim().length > 2,
  };
}

router.get('/:jobId/assets', (req, res) => {
  const db = getDb();
  const row = db
    .prepare('SELECT id, assets_json FROM jobs WHERE id = ?')
    .get(req.params['jobId']) as { id: string; assets_json: string | null } | undefined;

  if (!row) throw new AppError('JOB_NOT_FOUND', 'Job not found', 404);

  const response: ApiResponse<JobAssetsResponse> = {
    success: true,
    data: { assets: withPreviewUrls(parseAssetUses(row.assets_json)) },
  };
  res.json(response);
});

router.get('/', (_req, res) => {
  const rows = getDb()
    .prepare('SELECT * FROM jobs ORDER BY created_at DESC LIMIT 50')
    .all() as JobRow[];
  const videos = videoIdsByJob();

  const response: ApiResponse<JobResponse[]> = {
    success: true,
    data: rows.map((row) => rowToResponse(row, videos.get(row.id))),
  };
  res.json(response);
});

router.get('/:jobId', (req, res) => {
  const row = getDb()
    .prepare('SELECT * FROM jobs WHERE id = ?')
    .get(req.params['jobId']) as JobRow | undefined;

  if (!row) throw new AppError('JOB_NOT_FOUND', 'Job not found', 404);

  const response: ApiResponse<JobResponse> = {
    success: true,
    data: rowToResponse(row, videoIdForJob(row.id)),
  };
  res.json(response);
});

router.get('/:jobId/asset-options', (req, res) => {
  const doc = loadApproval(req.params['jobId'] ?? '');
  if (!doc) {
    throw new AppError(
      'ASSETS_NOT_READY',
      'This job has not reached the artwork step yet. Check again in a moment.',
      404,
    );
  }
  res.json({ success: true, data: toJobAssetOptions(doc) });
});

router.put('/:jobId/asset-picks', (req, res) => {
  const parsed = JobAssetPicksRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    throw new AppError('INVALID_ASSET_CHOICES', 'Every artwork slot needs one choice.', 400);
  }

  const jobId = req.params['jobId'] ?? '';
  const row = getDb().prepare('SELECT id, status FROM jobs WHERE id = ?').get(jobId) as
    | { id: string; status: string }
    | undefined;
  if (!row) throw new AppError('JOB_NOT_FOUND', 'Job not found', 404);
  if (row.status !== 'awaiting_assets') {
    throw new AppError(
      'NOT_AWAITING_ASSETS',
      `This job is not waiting for artwork (status: ${row.status}).`,
      409,
    );
  }

  const doc = loadApproval(jobId);
  if (!doc) throw new AppError('ASSETS_NOT_READY', 'Artwork options are not ready', 404);

  const validation = validateJobPicks(doc, parsed.data.picks);
  if (!validation.ok) {
    throw new AppError(validation.code, validation.message, 400);
  }

  // Reflect the confirmed choices in jobs.assets_json immediately, so the render
  // page shows the picked files instead of the pre-confirmation auto matches.
  const picksByKey = new Map(parsed.data.picks.map((pick) => [pick.key, pick.assetId]));
  for (const scene of doc.scenes) {
    for (const slot of scene.slots) {
      if (!picksByKey.has(slot.key)) continue;
      const assetId = picksByKey.get(slot.key) ?? null;
      const use = doc.uses[slot.useIndex];
      if (!use) continue;
      use.asset = assetId;
      if (assetId === null) {
        use.source = 'builtin';
      } else if (assetId.startsWith('user-uploads/')) {
        use.source = 'user';
      } else {
        const match = resolveAssetById(assetId);
        use.source = match ? assetSource(match.id) : use.source;
      }
      delete use.candidate;
      delete use.reason;
      delete use.tried;
    }
  }
  getDb()
    .prepare(`UPDATE jobs SET assets_json = ?, updated_at = datetime('now') WHERE id = ?`)
    .run(JSON.stringify(doc.uses), jobId);

  saveApproval(jobId, { ...doc, status: 'confirmed', picks: parsed.data.picks });
  getDb().prepare(`
    UPDATE jobs
    SET status = 'processing', current_step = 'applying_asset_choices', updated_at = datetime('now')
    WHERE id = ?
  `).run(jobId);
  logInfo('Assets', `Job ${jobId}: ${parsed.data.picks.length} artwork choice(s) confirmed`);

  res.json({ success: true });
});

router.post('/:jobId/cancel', (req, res) => {
  const db = getDb();
  const row = db.prepare('SELECT id, status FROM jobs WHERE id = ?').get(req.params['jobId']) as
    | { id: string; status: string }
    | undefined;

  if (!row) throw new AppError('JOB_NOT_FOUND', 'Job not found', 404);
  if (!['pending', 'processing', 'awaiting_assets'].includes(row.status)) {
    throw new AppError('CANNOT_CANCEL', `Cannot cancel job with status: ${row.status}`, 400);
  }

  db.prepare(`
    UPDATE jobs SET status = 'cancelled', updated_at = datetime('now') WHERE id = ?
  `).run(req.params['jobId']);
  logWarn('Job', `Cancelled ${req.params['jobId']}`);

  res.json({ success: true });
});

/**
 * Re-queue a job, optionally from a specific stage.
 *
 * `from: "approval"` keeps the storyboard, the artwork board and the user's
 * picks and goes straight to validation and rendering; `auto` (the default)
 * starts at the earliest stage whose artifact is missing. Only `pending` jobs are
 * refused — they are already in the queue.
 */
router.post('/:jobId/resume', (req, res) => {
  const parsed = JobResumeRequestSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    throw new AppError(
      'INVALID_RESUME_STAGE',
      'Choose a valid stage to resume from.',
      400,
      parsed.error.errors,
    );
  }

  const db = getDb();
  const row = db.prepare('SELECT id, status FROM jobs WHERE id = ?').get(req.params['jobId']) as
    | { id: string; status: string }
    | undefined;

  if (!row) throw new AppError('JOB_NOT_FOUND', 'Job not found', 404);
  if (row.status === 'pending') {
    throw new AppError('ALREADY_QUEUED', 'This job is already queued.', 409);
  }

  const from = parsed.data.from ?? 'auto';
  db.prepare(`
    UPDATE jobs
    SET status = 'pending',
        progress = 0,
        current_step = ?,
        error = NULL,
        retry_count = 0,
        scenes_completed = 0,
        scenes_total = 0,
        assets_json = NULL,
        resume_from = ?,
        updated_at = datetime('now')
    WHERE id = ?
  `).run(`resume:${from}`, from, req.params['jobId']);
  logInfo('Job', `Resumed ${req.params['jobId']} from ${from}`);

  res.json({ success: true, data: { jobId: req.params['jobId'], from } });
});

export default router;
