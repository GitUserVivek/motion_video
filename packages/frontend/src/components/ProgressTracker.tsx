import React from 'react';
import { STEP_LABELS } from '@edumotion/shared';

interface ProgressTrackerProps {
  progress: number;
  currentStep: string;
  status: string;
  error?: string | null;
  /** Scene render progress, reported by the backend while rendering. */
  scenesCompleted?: number;
  scenesTotal?: number;
}

export function ProgressTracker({
  progress,
  currentStep,
  status,
  error,
  scenesCompleted,
  scenesTotal,
}: ProgressTrackerProps): React.ReactElement {
  const pct = Math.round(progress);
  const label = STEP_LABELS[currentStep] ?? currentStep;
  const isError = status === 'failed';
  const isDone = status === 'completed';

  const fillClass = isError ? 'progress-fill progress-fill--bad' : isDone ? 'progress-fill progress-fill--ok' : 'progress-fill';

  return (
    <div style={{ padding: '22px 0 6px' }}>
      <div className="progress-head">
        <span>{label}</span>
        <span className="progress-pct" style={{ color: 'var(--text)' }}>{pct}%</span>
      </div>
      <div className="progress">
        <div className={fillClass} style={{ width: `${pct}%` }} />
      </div>
      {typeof scenesTotal === 'number' && scenesTotal > 0 && (
        <div style={{ marginTop: 16 }}>
          <div className="progress-head">
            <span>{isDone ? 'Scenes rendered' : 'Rendering scenes'}</span>
            <span className="progress-pct" style={{ color: 'var(--accent-bright)' }}>
              {scenesCompleted ?? 0} / {scenesTotal}
            </span>
          </div>
          <div className="progress progress--thin">
            <div
              className="progress-fill progress-fill--warm"
              style={{ width: `${Math.round(Math.min(1, (scenesCompleted ?? 0) / scenesTotal) * 100)}%` }}
            />
          </div>
        </div>
      )}

      {isError && error && (
        <div className="notice notice--warn" style={{ marginTop: 14 }}>
          {error}
        </div>
      )}
    </div>
  );
}
