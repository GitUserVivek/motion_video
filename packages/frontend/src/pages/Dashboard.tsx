import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { STEP_LABELS } from '@edumotion/shared';
import { api } from '../api/client.js';
import { useProjectStore } from '../store/projectStore.js';
import { ErrorNotice, LoadingState, errorMessage } from '../components/Feedback.js';

function ServiceBadge({ ok, label }: { ok: boolean; label: string }): React.ReactElement {
  return (
    <span className={`chip ${ok ? 'chip--ok' : 'chip--bad'}`}>
      <span className="chip-dot" aria-hidden="true" />
      {label}
    </span>
  );
}

export function Dashboard(): React.ReactElement {
  const reset = useProjectStore((s) => s.reset);
  const setActiveJob = useProjectStore((s) => s.setActiveJob);

  const healthQuery = useQuery({
    queryKey: ['health'],
    queryFn: api.health,
    refetchInterval: 15000,
  });
  const videosQuery = useQuery({
    queryKey: ['videos'],
    queryFn: api.listVideos,
  });
  const jobsQuery = useQuery({
    queryKey: ['jobs'],
    queryFn: api.listJobs,
    refetchInterval: 5000,
  });

  const health = healthQuery.data;
  const recentVideos = videosQuery.data?.slice(0, 3) ?? [];
  const activeJobs = (jobsQuery.data ?? []).filter(
    (job) => job.status === 'pending' || job.status === 'processing',
  );

  return (
    <div>
      <section className="hero">
        <span className="badge badge--accent">🎬 Local AI studio</span>
        <h1 className="hero-title" style={{ marginTop: 14 }}>Anupam Classes</h1>
        <p className="hero-sub">
          Turn a topic or your own narration into a finished educational video — script,
          voice, artwork and render, all on this machine.
        </p>
        <div className="hero-row">
          <Link to="/create" onClick={reset} className="btn btn--primary">
            ✨ Create a video
          </Link>
          <Link to="/history" className="btn btn--secondary">Open history</Link>
        </div>
      </section>

      {/* Service Health */}
      <section className="section">
        <div className="section-head">
          <h2 className="section-title">Service health</h2>
        </div>
        {healthQuery.isPending ? (
          <LoadingState label="Checking services…" />
        ) : healthQuery.isError ? (
          <ErrorNotice
            message={errorMessage(healthQuery.error, 'Could not check service health.')}
            onRetry={() => void healthQuery.refetch()}
          />
        ) : health ? (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <ServiceBadge ok={health.services.database} label="Database" />
            <ServiceBadge ok={health.services.llm} label="Local LLM" />
            <ServiceBadge ok={health.services.ffmpeg} label="FFmpeg" />
            <ServiceBadge ok={health.services.tts} label="TTS" />
            <ServiceBadge ok={health.services.renderer} label="Renderer" />
            {health.services.ollama !== undefined && (
              <ServiceBadge ok={health.services.ollama} label="Ollama" />
            )}
            <ServiceBadge ok={health.status === 'ok'} label={`Status: ${health.status}`} />
          </div>
        ) : null}
      </section>

      {jobsQuery.isError && (
        <ErrorNotice
          message={errorMessage(jobsQuery.error, 'Could not load in-progress renders.')}
          onRetry={() => void jobsQuery.refetch()}
        />
      )}

      {/* Active renders: lets a user return to a job after leaving the render screen. */}
      {activeJobs.length > 0 && (
        <section className="section">
          <div className="section-head">
            <h2 className="section-title">In progress</h2>
            <Link to="/history" className="section-action">All jobs →</Link>
          </div>
          <div className="list">
            {activeJobs.map((job) => (
              <Link
                key={job.jobId}
                to="/render"
                onClick={() => setActiveJob(job.jobId)}
                className="row-card"
              >
                <div className="grow">
                  <div className="row-title">
                    {STEP_LABELS[job.currentStep] ?? job.currentStep}
                  </div>
                  <div className="progress progress--thin" style={{ marginTop: 8 }}>
                    <div className="progress-fill" style={{ width: `${Math.round(job.progress)}%` }} />
                  </div>
                </div>
                <span className="chip chip--accent">{Math.round(job.progress)}% →</span>
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* Quick Start */}
      <section className="section">
        <div className="section-head">
          <h2 className="section-title">Quick start</h2>
        </div>
        <div className="quick-grid">
          <Link to="/create" onClick={reset} className="quick-card">
            <span className="quick-icon" aria-hidden="true">💡</span>
            <div className="quick-title">From Topic</div>
            <div className="quick-sub">AI generates your script</div>
          </Link>
          <Link to="/create" onClick={reset} className="quick-card">
            <span className="quick-icon" aria-hidden="true">📝</span>
            <div className="quick-title">Own Script</div>
            <div className="quick-sub">Paste your narration</div>
          </Link>
        </div>
      </section>

      {/* Recent Videos */}
      <section className="section" style={{ marginBottom: 0 }}>
        <div className="section-head">
          <h2 className="section-title">Recent videos</h2>
          <Link to="/history" className="section-action">View all →</Link>
        </div>

        {videosQuery.isError ? (
          <ErrorNotice
            message={errorMessage(videosQuery.error, 'Could not load recent videos.')}
            onRetry={() => void videosQuery.refetch()}
          />
        ) : videosQuery.isPending ? (
          <LoadingState label="Loading recent videos…" />
        ) : recentVideos.length === 0 ? (
          <div className="card card--flat">
            <p className="tiny">No videos yet. Create your first one above.</p>
          </div>
        ) : (
          <div className="list">
            {recentVideos.map((v) => (
              <div key={v.id} className="row-card">
                <div className="grow">
                  <div className="row-title" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {v.title}
                  </div>
                  <div className="row-meta">
                    {v.durationSeconds.toFixed(0)}s · {(v.sizeBytes / 1024 / 1024).toFixed(1)} MB
                  </div>
                </div>
                <a href={v.downloadUrl} className="btn btn--secondary btn--small">↓ Download</a>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
