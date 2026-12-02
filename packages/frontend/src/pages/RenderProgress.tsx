import React, { useEffect, useState } from 'react';
import { useNavigate, Link, Navigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client.js';
import { useProjectStore } from '../store/projectStore.js';
import { ProgressTracker } from '../components/ProgressTracker.js';
import { JobAssetBoard } from '../components/JobAssetBoard.js';
import { VideoPlayer } from '../components/VideoPlayer.js';
import { ErrorNotice, LoadingState, errorMessage } from '../components/Feedback.js';
import {
  STEP_LABELS,
  JOB_RESUME_STAGES,
  JOB_RESUME_STAGE_LABELS,
  type SceneAssetUsage,
  type JobResumeStage,
} from '@edumotion/shared';
import { ICON_PATHS } from '@edumotion/renderer/dist/utils/icons.js';

const STEPS = [
  'generating_audio',
  'aligning_subtitles',
  'discovering_assets',
  'planning_storyboard',
  'awaiting_asset_approval',
  'applying_asset_choices',
  'rendering',
  'muxing',
  'validating',
  'saving',
  'completed',
];

/** Group the flat per-tile report into one block per scene. */
function groupByScene(assets: SceneAssetUsage[]): Array<[number, SceneAssetUsage[]]> {
  const scenes = new Map<number, SceneAssetUsage[]>();
  for (const use of assets) {
    const picks = scenes.get(use.sceneIndex);
    if (picks) picks.push(use);
    else scenes.set(use.sceneIndex, [use]);
  }
  return [...scenes.entries()].sort((a, b) => a[0] - b[0]);
}

/**
 * The picture a tile actually used. Downloaded and library files come back with
 * a preview URL from the API; a built-in glyph has no file to fetch, so it gets
 * a neutral tile rather than a broken image.
 */
function AssetPreview({ pick }: { pick: SceneAssetUsage }): React.ReactElement {
  if (pick.previewUrl) {
    return <img src={pick.previewUrl} alt={pick.label} loading="lazy" className="art-thumb" />;
  }

  return (
    <div className="art-thumb art-thumb--glyph" title={`Built-in glyph: ${pick.icon}`}>
      <svg
        viewBox="0 0 100 100"
        role="img"
        aria-label={`Built-in ${pick.icon} icon`}
        style={{ width: 32, height: 32 }}
      >
        {ICON_PATHS[pick.icon as keyof typeof ICON_PATHS] ?? ICON_PATHS.book}
      </svg>
    </div>
  );
}

export function RenderProgress(): React.ReactElement {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { activeJobId, setCompletedVideo, reset } = useProjectStore();
  const [actionBusy, setActionBusy] = useState<'cancel' | 'resume' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // A resumed job can reuse the audio, the storyboard or the confirmed artwork
  // instead of paying for them again; `auto` starts at the earliest missing one.
  const [resumeFrom, setResumeFrom] = useState<JobResumeStage>('auto');

  const jobQuery = useQuery({
    queryKey: ['job', activeJobId],
    queryFn: () => api.getJob(activeJobId!),
    enabled: !!activeJobId,
    refetchInterval: (q) => {
      const status = q.state.data?.status;
      if (status === 'completed' || status === 'failed' || status === 'cancelled') return false;
      return 2000;
    },
  });
  const job = jobQuery.data;

  // The artwork report changes at most once per job, so it is fetched once from
  // its own endpoint instead of being repeated in every 2-second poll.
  const assetsQuery = useQuery({
    queryKey: ['job-assets', activeJobId],
    queryFn: () => api.getJobAssets(activeJobId!),
    enabled: !!activeJobId && job?.assetsAvailable === true,
    staleTime: Infinity,
    gcTime: Infinity,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
  const assetReport = assetsQuery.data;

  // The artwork report is rewritten when the user confirms their choices, so
  // re-fetch it once the job leaves the approval step instead of trusting a
  // cached copy taken before confirmation.
  useEffect(() => {
    if (job?.assetsAvailable && job.status !== 'awaiting_assets') {
      void assetsQuery.refetch();
    }
  }, [job?.status, job?.assetsAvailable]);

  // Stay on this page and play the result here; the preview route is still
  // reachable from the link below for sharing/download details.
  useEffect(() => {
    if (job?.status === 'completed' && job.videoId) {
      setCompletedVideo(job.videoId);
    }
  }, [job?.status, job?.videoId, setCompletedVideo]);

  if (!activeJobId) return <Navigate to="/create" replace />;

  async function handleCancel(): Promise<void> {
    if (!activeJobId || actionBusy) return;
    if (!window.confirm('Cancel this render? The job can be resumed later.')) return;

    setActionBusy('cancel');
    setActionError(null);
    try {
      await api.cancelJob(activeJobId);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['job', activeJobId] }),
        queryClient.invalidateQueries({ queryKey: ['jobs'] }),
      ]);
    } catch (e) {
      setActionError(errorMessage(e, 'Could not cancel this job.'));
    } finally {
      setActionBusy(null);
    }
  }

  async function handleResume(): Promise<void> {
    if (!activeJobId || actionBusy) return;

    setActionBusy('resume');
    setActionError(null);
    try {
      await api.resumeJob(activeJobId, resumeFrom);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['job', activeJobId] }),
        queryClient.invalidateQueries({ queryKey: ['jobs'] }),
      ]);
    } catch (e) {
      setActionError(errorMessage(e, 'Could not resume this job.'));
    } finally {
      setActionBusy(null);
    }
  }

  const completed = job?.status === 'completed';

  const assets = assetReport?.assets ?? [];
  const downloadedCount = assets.filter((use) => use.source === 'downloaded').length;
  const libraryCount = assets.filter((use) => use.source === 'library').length;
  const builtinCount = assets.filter((use) => use.source === 'builtin').length;
  const userCount = assets.filter((use) => use.source === 'user').length;

  return (
    <div className="page page--wide">
      <header className="page-head">
        <div>
          <span className={`badge ${completed ? 'badge--ok' : job?.status === 'failed' ? 'badge--bad' : 'badge--accent'}`}>
            {completed ? 'Completed' : job?.status === 'failed' ? 'Failed' : job?.status === 'awaiting_assets' ? 'Needs review' : 'Rendering'}
          </span>
          <h1 className="page-title" style={{ marginTop: 10 }}>
            {completed ? (job?.videoId ? 'Your Video Is Ready' : 'Render Complete') : 'Rendering Video'}
          </h1>
          <p className="page-subtitle">
            Job ID <code className="mono">{activeJobId}</code>
          </p>
        </div>
        <Link to="/history" className="page-link">← History</Link>
      </header>

      {jobQuery.isError && (
        <ErrorNotice
          message={errorMessage(jobQuery.error, 'Could not refresh this render. Retrying may restore it.')}
          onRetry={() => void jobQuery.refetch()}
        />
      )}
      {!job && jobQuery.isPending ? (
        <LoadingState label="Loading job status…" />
      ) : job ? (
        <>
          {/* While rendering, show the progress phases. Once the video is done,
              the phases are replaced on screen by the finished video itself. */}
          {job.status === 'awaiting_assets' && (
            <JobAssetBoard
              jobId={activeJobId}
              onConfirmed={() => {
                void queryClient.invalidateQueries({ queryKey: ['job', activeJobId] });
                void queryClient.invalidateQueries({ queryKey: ['job-assets', activeJobId] });
                void queryClient.invalidateQueries({ queryKey: ['jobs'] });
              }}
            />
          )}

          {!completed ? (
            <>
              <div className="card">
                <ProgressTracker
                  progress={job.progress}
                  currentStep={job.currentStep}
                  status={job.status}
                  error={job.error}
                  scenesCompleted={job.scenesCompleted}
                  scenesTotal={job.scenesTotal}
                />

                {/* Step list */}
                <div className="steps">
                  {STEPS.map((step) => {
                    const stepIndex = STEPS.indexOf(step);
                    const currentIndex = STEPS.indexOf(job.currentStep);
                    const done = stepIndex < currentIndex || job.status === 'completed';
                    const active = step === job.currentStep && job.status === 'processing';
                    return (
                      <div
                        key={step}
                        className={`step${done ? ' is-done' : ''}${active ? ' is-active' : ''}`}
                      >
                        <span className="step-marker" aria-hidden="true">
                          {done ? '✓' : active ? '•' : stepIndex + 1}
                        </span>
                        <span>{STEP_LABELS[step] ?? step}</span>
                        {step === 'rendering' && typeof job.scenesTotal === 'number' && job.scenesTotal > 0 && (
                          <span className="step-meta">
                            scene {job.scenesCompleted ?? 0}/{job.scenesTotal}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {actionError && <ErrorNotice message={actionError} />}

              {['failed', 'cancelled'].includes(job.status) && (
                <div
                  style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginTop: 20 }}
                >
                  <label className="tiny" htmlFor="resume-from">Resume from</label>
                  <select
                    id="resume-from"
                    value={resumeFrom}
                    onChange={(event) => setResumeFrom(event.target.value as JobResumeStage)}
                    disabled={!!actionBusy}
                  >
                    {JOB_RESUME_STAGES.map((stage) => (
                      <option key={stage} value={stage}>
                        {JOB_RESUME_STAGE_LABELS[stage]}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => void handleResume()}
                    disabled={!!actionBusy}
                    aria-busy={actionBusy === 'resume'}
                    className="btn btn--primary"
                  >
                    {actionBusy === 'resume' ? '⏳ Resuming…' : '↻ Resume Job'}
                  </button>
                </div>
              )}
            </>
          ) : (
            <section style={{ marginTop: 4 }}>
              <div className="done-banner">
                <span aria-hidden="true">✓</span> Render complete — the video is ready to watch
              </div>

              <div className="card card--deep">
                {job.videoId ? (
                  <VideoPlayer videoId={job.videoId} poster={api.thumbnailUrl(job.videoId)} />
                ) : (
                  <div className="notice">
                    The job completed, but the video file is not available. Check the output folder for this job.
                  </div>
                )}
              </div>

              <div style={{ marginTop: 20, display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => { reset(); navigate('/create'); }}
                  className="btn btn--primary"
                  style={{ flex: '1 1 160px' }}
                >
                  + Create Another
                </button>
                <Link to="/preview" className="btn btn--secondary" style={{ flex: '1 1 160px' }}>
                  Video details
                </Link>
                <Link to="/history" className="btn btn--secondary" style={{ flex: '1 1 160px' }}>
                  History
                </Link>
              </div>
            </section>
          )}

          {/* Artwork used: re-added and kept visible both while rendering and
              after completion, so the tiles each scene took stay on screen. */}
          {job.assetsAvailable ? (
            <section style={{ marginTop: 26 }}>
              <div className="section-head">
                <h2 className="section-title">Artwork used</h2>
              </div>

              {assetsQuery.isError ? (
                <ErrorNotice
                  message={errorMessage(assetsQuery.error, 'Could not load the artwork report.')}
                  onRetry={() => void assetsQuery.refetch()}
                />
              ) : assets.length > 0 ? (
                <>
                  <div className="render-summary">
                    <span className="chip chip--ok">{userCount} your upload{userCount === 1 ? '' : 's'}</span>
                    <span className="chip chip--accent">{downloadedCount} downloaded</span>
                    <span className="chip chip--plain">{libraryCount} from the local library</span>
                    <span className="chip chip--plain">{builtinCount} built-in glyph{builtinCount === 1 ? '' : 's'}</span>
                  </div>
                  <div className="list">
                    {groupByScene(assets).map(([sceneIndex, picks]) => (
                      <div key={sceneIndex} className="art-block">
                        <div className="section-title" style={{ marginBottom: 8 }}>
                          Scene {sceneIndex + 1}
                        </div>
                        {picks.map((pick, i) => (
                          <div key={`${pick.label}-${i}`} className="art-row">
                            <AssetPreview pick={pick} />
                            <div className="grow">
                              <div className="art-label">{pick.label}</div>
                              <div className="art-file" title={pick.asset ?? `built-in glyph (${pick.icon})`}>
                                {pick.asset ?? `built-in glyph (${pick.icon})`}
                              </div>
                            </div>
                            {pick.source === 'user' ? (
                              <span className="badge badge--ok">Yours</span>
                            ) : pick.source === 'downloaded' ? (
                              <span className="badge badge--accent">New</span>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    ))}
                  </div>
                </>
              ) : assetsQuery.isPending ? (
                <LoadingState label="Loading artwork…" />
              ) : (
                <p className="tiny">No artwork was picked for this job.</p>
              )}
            </section>
          ) : null}

          {['pending', 'processing', 'awaiting_assets'].includes(job.status) && (
            <>
              {actionError && <ErrorNotice message={actionError} />}
              <button
                type="button"
                onClick={() => void handleCancel()}
                disabled={!!actionBusy}
                aria-busy={actionBusy === 'cancel'}
                className="btn btn--danger"
                style={{ marginTop: 26 }}
              >
                {actionBusy === 'cancel' ? '⏳ Cancelling…' : 'Cancel Job'}
              </button>
            </>
          )}
        </>
      ) : null}
    </div>
  );
}
