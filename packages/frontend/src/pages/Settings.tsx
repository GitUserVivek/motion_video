import React, { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { AspectRatio, Settings } from '@edumotion/shared';
import { ASPECT_RATIOS } from '@edumotion/shared';
import { api } from '../api/client.js';
import { ErrorNotice, LoadingState, errorMessage } from '../components/Feedback.js';

export function SettingsPage(): React.ReactElement {
  const qc = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});

  const settingsQuery = useQuery<Settings>({
    queryKey: ['settings'],
    queryFn: api.getSettings,
  });
  const settings = settingsQuery.data;

  // React Query v5 removed the per-query `onSuccess` callback. Sync the form
  // when the settings arrive instead, without refetching or changing the cache.
  useEffect(() => {
    if (!settings) return;
    setForm({
      llm_model_name: settings.llmModelName,
      tts_engine: settings.ttsEngine,
      tts_voice: settings.ttsVoice,
      default_duration: String(settings.defaultDuration),
      default_aspect_ratio: settings.defaultAspectRatio,
      max_concurrent_jobs: String(settings.maxConcurrentJobs),
    });
  }, [settings]);

  const healthQuery = useQuery({
    queryKey: ['health'],
    queryFn: api.health,
    refetchInterval: 10000,
  });
  const health = healthQuery.data;

  async function handleSave(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (saving) return;

    setSaving(true);
    setSaved(false);
    setSaveError(null);
    try {
      await api.updateSettings(form);
      await qc.invalidateQueries({ queryKey: ['settings'] });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (e) {
      setSaveError(errorMessage(e, 'Could not save settings.'));
    } finally {
      setSaving(false);
    }
  }

  if (settingsQuery.isError) {
    return (
      <div className="page">
        <header className="page-head">
          <h1 className="page-title">Settings</h1>
        </header>
        <ErrorNotice
          message={errorMessage(settingsQuery.error, 'Could not load settings.')}
          onRetry={() => void settingsQuery.refetch()}
        />
      </div>
    );
  }

  if (settingsQuery.isPending || !settings) {
    return (
      <div className="page">
        <header className="page-head">
          <h1 className="page-title">Settings</h1>
        </header>
        <LoadingState label="Loading settings…" />
      </div>
    );
  }

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1 className="page-title">Settings</h1>
          <p className="page-subtitle">Models, speech and render defaults for this machine.</p>
        </div>
      </header>

      <section className="card">
        <h2 className="section-title" style={{ marginBottom: 14 }}>Service Health</h2>
        {healthQuery.isPending ? (
          <LoadingState label="Checking services…" />
        ) : healthQuery.isError ? (
          <ErrorNotice
            message={errorMessage(healthQuery.error, 'Could not check service health.')}
            onRetry={() => void healthQuery.refetch()}
          />
        ) : health ? (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {Object.entries(health.services).map(([svc, ok]) => (
              <span key={svc} className={`chip ${ok ? 'chip--ok' : 'chip--bad'}`}>
                <span className="chip-dot" aria-hidden="true" />
                {svc}
              </span>
            ))}
          </div>
        ) : null}
      </section>

      <form onSubmit={(event) => void handleSave(event)}>
        <section className="card">
          <h2 className="section-title" style={{ marginBottom: 14 }}>Local LLM</h2>
          <div className="field">
            <label htmlFor="llm-model" className="field-label">Model name</label>
            <input
              id="llm-model"
              value={form['llm_model_name'] ?? ''}
              onChange={(e) => setForm((f) => ({ ...f, llm_model_name: e.target.value }))}
              placeholder="qwen2.5-7b-instruct-q4"
              disabled={saving}
            />
            <p className="field-hint" style={{ wordBreak: 'break-word' }}>
              Models directory: <code style={{ color: 'var(--accent-bright)' }}>{settings.llmModelsDir}</code>
            </p>
          </div>
        </section>

        <section className="card">
          <h2 className="section-title" style={{ marginBottom: 14 }}>Text-to-Speech</h2>
          <div className="field">
            <label htmlFor="tts-engine" className="field-label">Engine</label>
            <select
              id="tts-engine"
              value={form['tts_engine'] ?? 'edge-tts'}
              onChange={(e) => setForm((f) => ({ ...f, tts_engine: e.target.value }))}
              disabled={saving}
            >
              <option value="edge-tts">edge-tts (recommended)</option>
              <option value="espeak">espeak-ng (offline fallback)</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="tts-voice" className="field-label">Voice</label>
            <input
              id="tts-voice"
              value={form['tts_voice'] ?? ''}
              onChange={(e) => setForm((f) => ({ ...f, tts_voice: e.target.value }))}
              placeholder="en-US-AriaNeural"
              disabled={saving}
            />
          </div>
        </section>

        <section className="card">
          <h2 className="section-title" style={{ marginBottom: 14 }}>Rendering</h2>
          <div className="field">
            <label htmlFor="default-duration" className="field-label">Default duration (seconds)</label>
            <input
              id="default-duration"
              type="number"
              min={10}
              value={form['default_duration'] ?? '40'}
              onChange={(e) => setForm((f) => ({ ...f, default_duration: e.target.value }))}
              disabled={saving}
            />
          </div>
          <div className="field">
            <label htmlFor="default-aspect" className="field-label">Default aspect ratio</label>
            <select
              id="default-aspect"
              value={form['default_aspect_ratio'] ?? '9:16'}
              onChange={(e) => setForm((f) => ({ ...f, default_aspect_ratio: e.target.value as AspectRatio }))}
              disabled={saving}
            >
              {(Object.keys(ASPECT_RATIOS) as AspectRatio[]).map((ratio) => (
                <option key={ratio} value={ratio}>{ASPECT_RATIOS[ratio].label}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="max-jobs" className="field-label">Max concurrent jobs</label>
            <input
              id="max-jobs"
              type="number"
              min={1}
              value={form['max_concurrent_jobs'] ?? '1'}
              onChange={(e) => setForm((f) => ({ ...f, max_concurrent_jobs: e.target.value }))}
              disabled={saving}
            />
          </div>
        </section>

        <p className="tiny" style={{ marginBottom: 14, wordBreak: 'break-word' }}>
          Output directory: <code style={{ color: 'var(--accent-bright)' }}>{settings.outputDir}</code>
        </p>

        {saveError && <ErrorNotice message={saveError} />}

        <button
          type="submit"
          disabled={saving}
          aria-busy={saving}
          className="btn btn--primary btn--block"
        >
          {saving ? 'Saving…' : saved ? '✓ Saved!' : 'Save Settings'}
        </button>
      </form>
    </div>
  );
}
