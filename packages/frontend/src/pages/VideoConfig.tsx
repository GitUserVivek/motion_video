import React, { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { api } from '../api/client.js';
import { useProjectStore } from '../store/projectStore.js';
import {
  DURATION_OPTIONS,
  ANIMATION_THEMES,
  LANGUAGES,
  ASPECT_RATIOS,
  defaultVoiceFor,
  normalizeLanguage,
  resolveInstructor,
  voicesForLanguage,
} from '@edumotion/shared';
import type { AspectRatio, AnimationTheme } from '@edumotion/shared';
import { ErrorNotice, errorMessage } from '../components/Feedback.js';

export function VideoConfig(): React.ReactElement {
  const navigate = useNavigate();
  const { script, videoConfig, setVideoConfig, setActiveJob } = useProjectStore();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const language = LANGUAGES.find(
    (entry) => entry.code === normalizeLanguage(videoConfig.language),
  ) ?? LANGUAGES[0];
  const voiceOptions = voicesForLanguage(language.code);

  // A stored job from another language (or an English default) must not reach
  // the renderer: an English voice reading a Marathi script floods the video
  // with the wrong phonemes.
  useEffect(() => {
    if (!voiceOptions.some(([id]) => id === videoConfig.voice)) {
      setVideoConfig({ voice: defaultVoiceFor(language.code) });
    }
  }, [language.code, videoConfig.voice, setVideoConfig]);

  if (!script) return <Navigate to="/create" replace />;

  const dimensions = ASPECT_RATIOS[videoConfig.aspectRatio];
  const instructor = resolveInstructor(videoConfig.voice);

  async function handleGenerate(): Promise<void> {
    setError(null);
    setLoading(true);
    try {
      const job = await api.generateVideo(script!.scriptId, videoConfig);
      setActiveJob(job.jobId);
      navigate('/render');
    } catch (e) {
      setError(errorMessage(e, 'Failed to start render'));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <span className="badge badge--accent">Step 3 of 3</span>
          <h1 className="page-title" style={{ marginTop: 10 }}>Video Settings</h1>
          <p className="page-subtitle">Choose how the final video should look and sound.</p>
        </div>
        <Link to="/script" className="page-link">← Edit script</Link>
      </header>

      <div className="card">
        <div className="field">
          <span className="field-label">Duration</span>
          <div className="segmented">
            {DURATION_OPTIONS.map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setVideoConfig({ duration: d })}
                disabled={loading}
                aria-pressed={videoConfig.duration === d}
                className={`segment${videoConfig.duration === d ? ' is-active' : ''}`}
              >
                {d}s
              </button>
            ))}
          </div>
          <p className="field-hint">Longer videos take more time to render.</p>
        </div>

        <div className="field">
          <span className="field-label">Aspect ratio</span>
          <div className="segmented">
            {(['9:16', '16:9', '1:1'] as AspectRatio[]).map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setVideoConfig({ aspectRatio: r })}
                disabled={loading}
                aria-pressed={videoConfig.aspectRatio === r}
                className={`segment${videoConfig.aspectRatio === r ? ' is-active' : ''}`}
              >
                {ASPECT_RATIOS[r].label}
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <label htmlFor="animation-theme" className="field-label">Animation theme</label>
          <select
            id="animation-theme"
            value={videoConfig.animationTheme}
            onChange={(e) => setVideoConfig({ animationTheme: e.target.value as AnimationTheme })}
            disabled={loading}
          >
            {ANIMATION_THEMES.map((t) => (
              <option key={t} value={t}>{t.charAt(0).toUpperCase() + t.slice(1)}</option>
            ))}
          </select>
        </div>

        <div className="field">
          <label htmlFor="voice-select" className="field-label">Voice ({language.nativeLabel})</label>
          <select
            id="voice-select"
            value={videoConfig.voice}
            onChange={(e) => setVideoConfig({ voice: e.target.value })}
            disabled={loading}
          >
            {voiceOptions.map(([id, v]) => (
              <option key={id} value={id}>{v.label}</option>
            ))}
          </select>
          <p className="field-hint">
            Instructor: <strong style={{ color: 'var(--text)' }}>{instructor.name}</strong> — the
            presenter changes with the selected voice. Narration language is {language.nativeLabel};{' '}
            <Link to="/create">change it on the Create page</Link>.
          </p>
        </div>

        <div className="check-row" style={{ marginBottom: 20 }}>
          {([['subtitles', 'Subtitles'], ['backgroundMusic', 'Background Music']] as const).map(([key, label]) => (
            <label key={key} className="check">
              <input
                type="checkbox"
                checked={videoConfig[key]}
                onChange={(e) => setVideoConfig({ [key]: e.target.checked })}
                disabled={loading}
              />
              {label}
            </label>
          ))}
        </div>

        <div className="notice">
          Output: {dimensions.width} × {dimensions.height} · {videoConfig.fps} fps ·{' '}
          {dimensions.label} · {videoConfig.duration}s
        </div>
      </div>

      {error && <ErrorNotice message={error} />}

      <button
        type="button"
        onClick={() => void handleGenerate()}
        disabled={loading}
        aria-busy={loading}
        className="btn btn--primary btn--block"
        style={{ marginTop: 20 }}
      >
        {loading ? '⏳ Queuing…' : '🎬 Create Video'}
      </button>
    </div>
  );
}
