import { describe, expect, it } from 'vitest';
import {
  isReusedStage,
  resolveResumeStage,
  type JobArtifacts,
} from '../services/job.resume.js';

function artifacts(overrides: Partial<JobArtifacts> = {}): JobArtifacts {
  return {
    audio: false,
    subtitles: false,
    analysis: false,
    storyboard: false,
    approval: false,
    video: false,
    ...overrides,
  };
}

const all = artifacts({
  audio: true,
  subtitles: true,
  analysis: true,
  storyboard: true,
  approval: true,
});

describe('resolveResumeStage', () => {
  it('starts from audio when nothing has been produced', () => {
    expect(resolveResumeStage('auto', artifacts())).toBe('audio');
  });

  it('auto reuses every artifact that exists', () => {
    expect(resolveResumeStage(undefined, artifacts({ audio: true, subtitles: true }))).toBe(
      'analysis',
    );
    expect(
      resolveResumeStage('auto', artifacts({ audio: true, subtitles: true, analysis: true })),
    ).toBe('storyboard');
    expect(
      resolveResumeStage(
        'auto',
        artifacts({ audio: true, subtitles: true, analysis: true, storyboard: true }),
      ),
    ).toBe('assets');
    expect(resolveResumeStage('auto', all)).toBe('approval');
  });

  it('resumes straight at approval, keeping the storyboard and saved picks', () => {
    expect(resolveResumeStage('approval', all)).toBe('approval');
    expect(resolveResumeStage('render', all)).toBe('render');
  });

  it('falls back to the stage that rebuilds a missing prerequisite', () => {
    // The user asked for a render, but the storyboard was deleted.
    expect(
      resolveResumeStage(
        'render',
        artifacts({ audio: true, subtitles: true, analysis: true }),
      ),
    ).toBe('storyboard');

    // Audio is there, the analysis is not: re-run the analysis instead of the TTS.
    expect(resolveResumeStage('storyboard', artifacts({ audio: true, subtitles: true }))).toBe(
      'analysis',
    );
    // Nothing reusable at all.
    expect(resolveResumeStage('approval', artifacts())).toBe('audio');
  });

  it('never reuses the audio step itself', () => {
    expect(isReusedStage('audio', 'analysis')).toBe(false);
    expect(isReusedStage('approval', 'analysis')).toBe(true);
    expect(isReusedStage('approval', 'storyboard')).toBe(true);
    expect(isReusedStage('storyboard', 'storyboard')).toBe(false);
  });
});
