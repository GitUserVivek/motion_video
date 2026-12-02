import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client.js';
import { VideoPlayer } from '../components/VideoPlayer.js';
import { ErrorNotice, LoadingState, errorMessage } from '../components/Feedback.js';
import { useProjectStore } from '../store/projectStore.js';
import {
  STEP_LABELS,
  JOB_RESUME_STAGES,
  JOB_RESUME_STAGE_LABELS,
  type VideoListItem,
  type JobResumeStage,
} from '@edumotion/shared';

export function History(): React.ReactElement {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const setActiveJob = useProjectStore((state) => state.setActiveJob);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [resuming, setResuming] = useState<string | null>(null);
  const [resumeStage, setResumeStage] = useState<Record<string, JobResumeStage>>({});
  const [playing, setPlaying] = useState<VideoListItem | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const videosQuery = useQuery({
    queryKey: ['videos'],
    queryFn: api.listVideos,
  });

  // A failed render never produces a video row, so without jobs the history
  // page looks empty and the error is invisible.
  const jobsQuery = useQuery({
    queryKey: ['jobs'],
    queryFn: api.listJobs,
    refetchInterval: 5000,
  });

  const videos = videosQuery.data;
  const jobs = jobsQuery.data;

  const activeJobs = (jobs ?? []).filter(
    (job) => job.status === 'pending' || job.status === 'processing',
  );
  const failedJobs = (jobs ?? []).filter(
    (job) => job.status === 'failed' || job.status === 'cancelled',
  );

  useEffect(() => {
    if (!playing) return;
    function onKey(event: KeyboardEvent): void {
      if (event.key === 'Escape') setPlaying(null);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [playing]);

  async function handleDelete(id: string): Promise<void> {
    if (!confirm('Delete this video? This cannot be undone.')) return;
    setDeleting(id);
    setActionError(null);
    try {
      await api.deleteVideo(id);
      await qc.invalidateQueries({ queryKey: ['videos'] });
    } catch (e) {
      setActionError(errorMessage(e, 'Could not delete this video.'));
    } finally {
      setDeleting(null);
    }
  }

  async function handleResume(jobId: string): Promise<void> {
    setResuming(jobId);
    setActionError(null);
    try {
      await api.resumeJob(jobId, resumeStage[jobId] ?? 'auto');
      await qc.invalidateQueries({ queryKey: ['jobs'] });
      setActiveJob(jobId);
      navigate('/render');
    } catch (e) {
      setActionError(errorMessage(e, 'Could not resume this job.'));
    } finally {
      setResuming(null);
    }
  }

  function handleOpenJob(jobId: string): void {
    setActiveJob(jobId);
    navigate('/render');
  }

  const hasNothing =
    !videosQuery.isPending &&
    !jobsQuery.isPending &&
    !videosQuery.isError &&
    !jobsQuery.isError &&
    !videos?.length &&
    !activeJobs.length &&
    !failedJobs.length;

  return (
    <div>
      <header className="page-head">
        <div>
          <h1 className="page-title">Generation History</h1>
          <p className="page-subtitle">Every render on this machine, finished or still running.</p>
        </div>
        <Link to="/create" className="btn btn--primary btn--small">+ New video</Link>
      </header>

      {videosQuery.isError && (
        <ErrorNotice
          message={errorMessage(videosQuery.error, 'Could not load your videos.')}
          onRetry={() => void videosQuery.refetch()}
        />
      )}
      {jobsQuery.isError && (
        <ErrorNotice
          message={errorMessage(jobsQuery.error, 'Could not load your render jobs.')}
          onRetry={() => void jobsQuery.refetch()}
        />
      )}
      {actionError && <ErrorNotice message={actionError} />}

      {activeJobs.length > 0 && (
        <section className="section">
          <div className="section-head">
            <h2 className="section-title">In progress</h2>
          </div>
          <div className="list">
            {activeJobs.map((job) => (
              <div key={job.jobId} className="row-card">
                <div className="grow" style={{ minWidth: 200 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6, flexWrap: 'wrap' }}>
                    <span className="badge badge--accent">{job.status}</span>
                    <code className="mono">{job.jobId}</code>
                  </div>
                  <div className="row-title" style={{ fontSize: 13, fontWeight: 600 }}>
                    {STEP_LABELS[job.currentStep] ?? job.currentStep}
                  </div>
                  <div className="progress progress--thin" style={{ marginTop: 9 }}>
                    <div className="progress-fill" style={{ width: `${Math.round(job.progress)}%` }} />
                  </div>
                </div>
                <div className="row" style={{ flexShrink: 0 }}>
                  <span className="progress-pct" style={{ color: 'var(--accent-bright)' }}>
                    {Math.round(job.progress)}%
                  </span>
                  <button
                    type="button"
                    onClick={() => handleOpenJob(job.jobId)}
                    className="btn btn--secondary btn--small"
                  >
                    View progress →
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {videosQuery.isPending ? (
        <LoadingState label="Loading videos…" />
      ) : videos?.length ? (
        <section className="section">
          <div className="section-head">
            <h2 className="section-title">Videos</h2>
            <span className="tiny">{videos.length} total</span>
          </div>
          <div className="list">
            {videos.map((v) => (
              <div key={v.id} className="row-card">
                <button
                  type="button"
                  onClick={() => setPlaying(v)}
                  aria-label={`Play ${v.title}`}
                  className="thumb"
                >
                  {v.thumbnailUrl ? (
                    <img src={v.thumbnailUrl} alt="" />
                  ) : (
                    <span className="thumb-fallback" />
                  )}
                  <span className="thumb-play" aria-hidden="true">▶</span>
                </button>
                <div className="grow" style={{ minWidth: 160 }}>
                  <div className="row-title" style={{ fontSize: 15, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {v.title}
                  </div>
                  <div className="row-meta">
                    {v.durationSeconds.toFixed(0)}s · {(v.sizeBytes / 1024 / 1024).toFixed(2)} MB ·{' '}
                    {new Date(v.createdAt).toLocaleString()}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8, flexShrink: 0, flexWrap: 'wrap' }}>
                  <button type="button" onClick={() => setPlaying(v)} className="btn btn--secondary btn--small">
                    ▶ Play
                  </button>
                  <a href={api.downloadUrl(v.id)} className="btn btn--secondary btn--small">↓ Download</a>
                  <button
                    type="button"
                    onClick={() => void handleDelete(v.id)}
                    disabled={deleting === v.id}
                    aria-label={`Delete ${v.title}`}
                    className="btn btn--danger btn--small"
                  >
                    {deleting === v.id ? '…' : '🗑'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : !hasNothing ? (
        <p className="tiny">No completed videos yet.</p>
      ) : null}

      {failedJobs.length > 0 && (
        <section className="section" style={{ marginTop: videos?.length || activeJobs.length ? 24 : 0 }}>
          <div className="section-head">
            <h2 className="section-title">Failed renders</h2>
          </div>
          <div className="list">
            {failedJobs.map((job) => (
              <div key={job.jobId} className="row-card" style={{ alignItems: 'flex-start' }}>
                <div className="grow" style={{ minWidth: 200 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6, flexWrap: 'wrap' }}>
                    <span className={`badge ${job.status === 'failed' ? 'badge--bad' : 'badge--warn'}`}>
                      {job.status}
                    </span>
                    <code className="mono">{job.jobId}</code>
                  </div>
                  <pre className="error-pre">{job.error ?? 'No error message recorded.'}</pre>
                </div>
                <div style={{ display: 'flex', gap: 8, flexShrink: 0, alignItems: 'center' }}>
                  <select
                    value={resumeStage[job.jobId] ?? 'auto'}
                    onChange={(event) =>
                      setResumeStage((current) => ({
                        ...current,
                        [job.jobId]: event.target.value as JobResumeStage,
                      }))
                    }
                    disabled={resuming === job.jobId}
                    aria-label={`Stage to resume job ${job.jobId} from`}
                    className="btn--small"
                  >
                    {JOB_RESUME_STAGES.map((stage) => (
                      <option key={stage} value={stage}>
                        {JOB_RESUME_STAGE_LABELS[stage]}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => void handleResume(job.jobId)}
                    disabled={resuming === job.jobId}
                    aria-busy={resuming === job.jobId}
                    className="btn btn--secondary btn--small"
                  >
                    {resuming === job.jobId ? '…' : '↻ Resume'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {hasNothing && (
        <div className="empty-state card card--flat">
          <div className="empty-state-icon">🎬</div>
          <p>No videos yet. <Link to="/create">Create your first one.</Link></p>
        </div>
      )}

      {playing && (
        <div className="modal-backdrop" onClick={() => setPlaying(null)}>
          <div className="modal" onClick={(event) => event.stopPropagation()}>
            <div className="modal-head">
              <div className="modal-title">{playing.title}</div>
              <button
                type="button"
                onClick={() => setPlaying(null)}
                aria-label="Close player"
                className="btn btn--ghost btn--small"
              >
                ✕
              </button>
            </div>
            <VideoPlayer
              key={playing.id}
              videoId={playing.id}
              title={playing.title}
              poster={playing.thumbnailUrl ?? undefined}
            />
          </div>
        </div>
      )}
    </div>
  );
}
