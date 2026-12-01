import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { config } from '../config.js';
import { reconcileInterruptedJobs, updateJob } from '../workers/render.worker.js';

/**
 * Queue recovery regression tests.
 *
 * The old worker re-queued every job left in processing/awaiting_assets, even
 * when its video had already been saved, and progress updates overwrote a user's
 * cancellation. Both put finished or cancelled jobs back into the queue.
 */

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'edumotion-queue-'));
const dataDir = path.join(root, 'data');
const outputDir = path.join(root, 'output');
const dbDir = path.join(dataDir, 'db');

const storage = config.storage as unknown as { dataDir: string; outputDir: string };
const original = { dataDir: storage.dataDir, outputDir: storage.outputDir };

interface JobRow {
  id: string;
  status: string;
  progress: number;
  current_step: string;
  error: string | null;
  retry_count: number;
  created_at: string;
  updated_at: string;
}

function job(id: string, status: string): JobRow {
  return {
    id,
    status,
    progress: 0,
    current_step: status,
    error: null,
    retry_count: 0,
    created_at: '2026-12-01 10:00:00',
    updated_at: '2026-12-01 10:00:00',
  };
}

function readJobs(): JobRow[] {
  return JSON.parse(fs.readFileSync(path.join(dbDir, 'jobs.json'), 'utf-8')) as JobRow[];
}

beforeAll(() => {
  storage.dataDir = dataDir;
  storage.outputDir = outputDir;
  fs.mkdirSync(dbDir, { recursive: true });

  fs.writeFileSync(
    path.join(dbDir, 'jobs.json'),
    JSON.stringify(
      [
        job('job-processing', 'processing'),
        job('job-awaiting', 'awaiting_assets'),
        job('job-mp4-without-record', 'processing'),
        job('job-saved-video', 'processing'),
        job('job-cancelled', 'cancelled'),
        job('job-completed', 'completed'),
      ],
      null,
      2,
    ),
  );

  fs.writeFileSync(
    path.join(dbDir, 'videos.json'),
    JSON.stringify(
      [
        {
          id: 'vid-job-saved-video',
          job_id: 'job-saved-video',
          file_path: path.join(outputDir, 'job-saved-video', 'video.mp4'),
          duration_sec: 40,
          size_bytes: 1024,
          created_at: '2026-12-01 10:30:00',
        },
      ],
      null,
      2,
    ),
  );

  fs.mkdirSync(path.join(outputDir, 'job-mp4-without-record'), { recursive: true });
  fs.writeFileSync(path.join(outputDir, 'job-mp4-without-record', 'video.mp4'), 'mp4 bytes');
});

afterAll(() => {
  storage.dataDir = original.dataDir;
  storage.outputDir = original.outputDir;
  fs.rmSync(root, { recursive: true, force: true });
});

describe('queue recovery', () => {
  it('never re-queues a job that already has a video', () => {
    const result = reconcileInterruptedJobs();
    const rows = new Map(readJobs().map((row) => [row.id, row]));

    expect(result).toEqual({ requeued: 2, completed: 1, failed: 1 });
    expect(rows.get('job-processing')?.status).toBe('pending');
    expect(rows.get('job-awaiting')?.status).toBe('pending');
    expect(rows.get('job-saved-video')?.status).toBe('completed');
    expect(rows.get('job-cancelled')?.status).toBe('cancelled');
    expect(rows.get('job-completed')?.status).toBe('completed');

    const interrupted = rows.get('job-mp4-without-record');
    expect(interrupted?.status).toBe('failed');
    expect(interrupted?.current_step).toBe('interrupted');
    expect(interrupted?.error).toContain('video.mp4');
    expect(interrupted?.error).toContain('resume');
  });

  it('is idempotent: a second recovery finds nothing to do', () => {
    expect(reconcileInterruptedJobs()).toEqual({ requeued: 0, completed: 0, failed: 0 });
  });
});

describe('terminal job statuses', () => {
  it('does not let a progress update resurrect a cancelled job', () => {
    updateJob('job-cancelled', 'processing', 55, 'rendering');
    expect(readJobs().find((row) => row.id === 'job-cancelled')?.status).toBe('cancelled');
  });

  it('does not move a completed job back to processing', () => {
    updateJob('job-completed', 'processing', 40, 'rendering');
    expect(readJobs().find((row) => row.id === 'job-completed')?.status).toBe('completed');
  });

  it('still records a legitimate cancellation and terminal failure', () => {
    updateJob('job-processing', 'cancelled', 34, 'cancelled');
    updateJob('job-processing', 'processing', 50, 'rendering');
    const cancelled = readJobs().find((row) => row.id === 'job-processing');
    expect(cancelled?.status).toBe('cancelled');

    updateJob('job-awaiting', 'failed', 0, 'failed', 'boom');
    const failed = readJobs().find((row) => row.id === 'job-awaiting');
    expect(failed?.status).toBe('failed');
    expect(failed?.error).toBe('boom');
  });
});
