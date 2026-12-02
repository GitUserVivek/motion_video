import fs from 'fs';
import type { JobResumeStage } from '@edumotion/shared';
import { jobFiles } from './job.files.js';

/**
 * Stage-aware resume.
 *
 * The worker used to be all-or-nothing: every attempt re-synthesised the audio,
 * re-ran the analysis and re-planned the storyboard, even when `output/<jobId>/`
 * already held all of it — so re-queueing a job that was only waiting for a
 * render threw away minutes of model work and the user's artwork choices.
 *
 * This module decides where a resumed job may start, using the artifacts that
 * actually exist. It never invents work: a stage is only reused when the file it
 * needs is present and non-empty, and the choice degrades to the earliest
 * missing prerequisite otherwise.
 */

/** The pipeline in order. Each entry after the first consumes the previous artifact. */
export const PIPELINE_STAGES = [
  'audio',
  'analysis',
  'storyboard',
  'assets',
  'approval',
  'render',
] as const;

export type PipelineStage = (typeof PIPELINE_STAGES)[number];

export interface JobArtifacts {
  /** audio.wav — the narration that was synthesised. */
  audio: boolean;
  /** subtitles.json — caption cues, also the audio length used for framing. */
  subtitles: boolean;
  /** content-analysis.json — the understanding the storyboard was planned from. */
  analysis: boolean;
  /** storyboard.json — the directed storyboard with its artwork inlined. */
  storyboard: boolean;
  /** asset-approval.json — the artwork board, with the user's picks. */
  approval: boolean;
  /** video.mp4 — the finished render. */
  video: boolean;
}

function present(file: string): boolean {
  try {
    return fs.statSync(file).size > 0;
  } catch {
    return false;
  }
}

export function inspectJobArtifacts(jobId: string): JobArtifacts {
  return {
    audio: present(jobFiles.audio(jobId)),
    subtitles: present(jobFiles.subtitlesJson(jobId)),
    analysis: present(jobFiles.contentAnalysis(jobId)),
    storyboard: present(jobFiles.storyboard(jobId)),
    approval: present(jobFiles.assetApproval(jobId)),
    video: present(jobFiles.video(jobId)),
  };
}

export function stageIndex(stage: PipelineStage): number {
  return PIPELINE_STAGES.indexOf(stage);
}

/** Artifacts a stage consumes, in the order they are produced. */
function canStartAt(stage: PipelineStage, artifacts: JobArtifacts): boolean {
  switch (stage) {
    case 'audio':
      return true;
    case 'analysis':
      return artifacts.audio && artifacts.subtitles;
    case 'storyboard':
      return artifacts.analysis;
    case 'assets':
      return artifacts.storyboard;
    case 'approval':
    case 'render':
      return artifacts.storyboard && artifacts.audio && artifacts.subtitles;
    default:
      return false;
  }
}

/**
 * Earliest stage that still has to run.
 *
 * `requested` is what the caller asked for (`auto` by default). If its
 * prerequisites are gone — an artifact deleted from the job folder, a job moved
 * from another machine — the answer falls back to the stage that rebuilds them,
 * never to a stage that would read a missing file.
 */
export function resolveResumeStage(
  requested: JobResumeStage | undefined,
  artifacts: JobArtifacts,
): PipelineStage {
  const clamp = (stage: PipelineStage): PipelineStage => {
    if (canStartAt(stage, artifacts)) return stage;
    // Walk backwards to the last stage whose prerequisites exist.
    for (let index = stageIndex(stage) - 1; index >= 0; index--) {
      const candidate = PIPELINE_STAGES[index];
      if (candidate && canStartAt(candidate, artifacts)) return candidate;
    }
    return 'audio';
  };

  if (requested && requested !== 'auto') return clamp(requested);

  // auto: the first stage whose output is missing.
  if (!artifacts.audio || !artifacts.subtitles) return 'audio';
  if (!artifacts.analysis) return 'analysis';
  if (!artifacts.storyboard) return 'storyboard';
  if (artifacts.approval) return 'approval';
  return 'assets';
}

/** True when the job may skip producing `stage`'s artifact. */
export function isReusedStage(start: PipelineStage, stage: Exclude<PipelineStage, 'audio'>): boolean {
  return stageIndex(start) > stageIndex(stage);
}
