import React from 'react';
import { Navigate, useNavigate, Link } from 'react-router-dom';
import { useProjectStore } from '../store/projectStore.js';
import { VideoPlayer } from '../components/VideoPlayer.js';
import { ErrorNotice, LoadingState, errorMessage } from '../components/Feedback.js';
import { api } from '../api/client.js';
import { useQuery } from '@tanstack/react-query';

export function VideoPreview(): React.ReactElement {
  const navigate = useNavigate();
  const { completedVideoId, reset } = useProjectStore();

  const videosQuery = useQuery({
    queryKey: ['videos'],
    queryFn: api.listVideos,
    enabled: !!completedVideoId,
  });

  if (!completedVideoId) return <Navigate to="/history" replace />;

  const video = videosQuery.data?.find((v) => v.id === completedVideoId);
  const downloadUrl = api.downloadUrl(completedVideoId);

  return (
    <div className="page page--wide">
      <header className="page-head">
        <div>
          <span className="badge badge--ok">Ready</span>
          <h1 className="page-title" style={{ marginTop: 10 }}>Your Video</h1>
        </div>
        <Link to="/history" className="page-link">← Back to History</Link>
      </header>

      {videosQuery.isError ? (
        <ErrorNotice
          message={errorMessage(videosQuery.error, 'Could not load video details. Playback may still work.')}
          onRetry={() => void videosQuery.refetch()}
        />
      ) : videosQuery.isPending ? (
        <LoadingState label="Loading video details…" />
      ) : video ? (
        <div className="card" style={{ marginBottom: 18 }}>
          <div className="row-title">{video.title}</div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
            <span className="chip chip--plain">{video.durationSeconds.toFixed(1)}s</span>
            <span className="chip chip--plain">{(video.sizeBytes / 1024 / 1024).toFixed(2)} MB</span>
            <span className="chip chip--plain">{new Date(video.createdAt).toLocaleString()}</span>
          </div>
        </div>
      ) : (
        <div className="notice notice--warn" style={{ marginBottom: 18 }}>
          This video is no longer in your history. Playback and download may still work if the file is on disk.
        </div>
      )}

      <div className="card card--deep">
        <VideoPlayer
          videoId={completedVideoId}
          title={video?.title}
          poster={video?.thumbnailUrl ?? undefined}
        />
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <div className="section-title" style={{ marginBottom: 8 }}>Share or download link</div>
        <a href={downloadUrl} className="mono" style={{ wordBreak: 'break-all', color: 'var(--accent-bright)' }}>
          {downloadUrl}
        </a>
      </div>

      <div style={{ marginTop: 20, display: 'flex', gap: 12, flexWrap: 'wrap' }}>
        <button
          type="button"
          onClick={() => { reset(); navigate('/create'); }}
          className="btn btn--primary"
          style={{ flex: '1 1 180px' }}
        >
          + Create Another
        </button>
        <Link to="/history" className="btn btn--secondary" style={{ flex: '1 1 180px' }}>
          View History
        </Link>
      </div>
    </div>
  );
}
