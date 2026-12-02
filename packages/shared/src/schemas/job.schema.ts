import { z } from 'zod';

export const JobStatusSchema = z.enum([
  'pending',
  'processing',
  'awaiting_assets',
  'completed',
  'failed',
  'cancelled',
]);

export const JobSchema = z.object({
  id: z.string().uuid(),
  projectId: z.string().uuid(),
  status: JobStatusSchema,
  progress: z.number().min(0).max(100),
  currentStep: z.string(),
  error: z.string().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  retryCount: z.number().int().min(0).max(3),
});

export const VideoConfigSchema = z.object({
  duration: z.number().int().min(10).max(300),
  aspectRatio: z.enum(['9:16', '16:9', '1:1']),
  language: z.string().min(2).max(10),
  voice: z.string().min(1),
  animationTheme: z.enum(['modern', 'playful', 'minimal', 'educational']),
  subtitles: z.boolean(),
  backgroundMusic: z.boolean(),
  fps: z.number().int().min(24).max(60),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});

export const GenerateVideoRequestSchema = z.object({
  scriptId: z.string().uuid(),
  config: VideoConfigSchema,
});

/**
 * Stages a job can be resumed from.
 *
 * Every stage after the first one has an artifact in `output/<jobId>/`, so a
 * resumed job reuses what it already produced instead of paying for the audio,
 * the analysis or the storyboard again. `auto` starts at the earliest stage
 * whose artifact is missing.
 */
export const JOB_RESUME_STAGES = [
  'auto',
  'audio',
  'analysis',
  'storyboard',
  'assets',
  'approval',
  'render',
] as const;

export type JobResumeStage = (typeof JOB_RESUME_STAGES)[number];

/** Labels for the resume picker, in `JOB_RESUME_STAGES` order. */
export const JOB_RESUME_STAGE_LABELS: Record<JobResumeStage, string> = {
  auto: 'Earliest missing step',
  audio: 'Audio & captions',
  analysis: 'Content analysis',
  storyboard: 'Storyboard',
  assets: 'Artwork search',
  approval: 'Artwork choices',
  render: 'Render only',
};

export const JobResumeRequestSchema = z.object({
  from: z.enum(JOB_RESUME_STAGES).optional(),
});
