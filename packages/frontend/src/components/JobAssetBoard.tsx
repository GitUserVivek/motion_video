import React, { useEffect, useState } from 'react';
import type {
  AssetChoiceCandidate,
  AssetChoiceSlot,
  AssetSourceInfo,
  AssetSourceLink,
  JobAssetOptions,
  JobAssetPick,
} from '@edumotion/shared';
import { ICON_PATHS } from '@edumotion/renderer/dist/utils/icons.js';
import { api } from '../api/client.js';
import { errorMessage } from './Feedback.js';

interface Props {
  jobId: string;
  /** Called after every slot has been confirmed and the job is queued again. */
  onConfirmed: () => void;
}

function glyphFor(icon: string): React.ReactElement {
  return ICON_PATHS[icon as keyof typeof ICON_PATHS] ?? ICON_PATHS.book;
}

/**
 * Artwork confirmation between storyboard planning and rendering.
 *
 * The storyboard decides the tiles, so this is the first place the real pictures
 * can be shown. Every tile offers up to three library candidates plus the
 * built-in glyph the renderer would draw instead, and the job does not render
 * until all of them have been confirmed.
 */
export function JobAssetBoard({ jobId, onConfirmed }: Props): React.ReactElement {
  const [options, setOptions] = useState<JobAssetOptions | null>(null);
  const [picks, setPicks] = useState<Record<string, string | null>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [queries, setQueries] = useState<Record<string, string>>({});
  const [results, setResults] = useState<Record<string, AssetChoiceCandidate[]>>({});
  const [searched, setSearched] = useState<Record<string, string>>({});
  const [searching, setSearching] = useState<string | null>(null);
  const [manualSources, setManualSources] = useState<Record<string, AssetSourceLink[]>>({});
  const [providerOptions, setProviderOptions] = useState<AssetSourceInfo[]>([]);
  const [selectedProviders, setSelectedProviders] = useState<string[]>([]);
  const [sourcesBusy, setSourcesBusy] = useState<string | null>(null);
  const [uploading, setUploading] = useState<string | null>(null);

  async function load(): Promise<void> {
    setLoading(true);
    setError(null);
    try {
      const next = await api.getJobAssetOptions(jobId);
      const byKey: Record<string, string | null> = {};
      for (const saved of next.picks) byKey[saved.key] = saved.assetId;
      for (const scene of next.scenes) {
        for (const slot of scene.slots) {
          if (!(slot.key in byKey)) byKey[slot.key] = slot.autoAssetId ?? null;
        }
      }
      setOptions(next);
      setPicks(byKey);
    } catch (e) {
      setError(errorMessage(e, 'Could not load the artwork for this job.'));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobId]);

  useEffect(() => {
    api
      .getAssetSources('')
      .then((response) => {
        const integrated = response.integrated.filter(
          (source) => source.enabled && source.configured,
        );
        setProviderOptions(integrated);
        setSelectedProviders(integrated.map((source) => source.id));
      })
      .catch(() => {});
  }, []);

  const slots = options?.scenes.flatMap((scene) => scene.slots) ?? [];
  const confirmedCount = slots.filter((slot) => slot.key in picks).length;
  const fileCandidates = slots.filter((slot) => picks[slot.key]).length;
  const builtinChoices = confirmedCount - fileCandidates;

  function choose(slot: AssetChoiceSlot, assetId: string | null): void {
    setPicks((current) => ({ ...current, [slot.key]: assetId }));
  }

  async function search(slot: AssetChoiceSlot): Promise<void> {
    const query = (queries[slot.key] ?? '').trim();
    if (query.length < 2 || searching) return;
    setSearching(slot.key);
    setError(null);
    try {
      const found = await api.searchArtwork(
        query,
        selectedProviders.length > 0 ? selectedProviders : undefined,
      );
      setResults((current) => ({ ...current, [slot.key]: found }));
      setSearched((current) => ({ ...current, [slot.key]: query }));
    } catch (e) {
      setError(errorMessage(e, 'Could not search the artwork library.'));
    } finally {
      setSearching(null);
    }
  }

  async function uploadFile(slot: AssetChoiceSlot, file: File): Promise<void> {
    setUploading(slot.key);
    setError(null);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error ?? new Error('Could not read file'));
        reader.readAsDataURL(file);
      });
      const candidate = await api.uploadAsset(dataUrl, file.type, file.name);
      setResults((current) => ({
        ...current,
        [slot.key]: [...(current[slot.key] ?? []), candidate],
      }));
      setSearched((current) => ({ ...current, [slot.key]: 'uploaded' }));
      choose(slot, candidate.id);
    } catch (e) {
      setError(errorMessage(e, 'Could not upload the artwork.'));
    } finally {
      setUploading(null);
    }
  }

  async function toggleSources(slot: AssetChoiceSlot): Promise<void> {
    if (manualSources[slot.key]) {
      setManualSources((current) => {
        const next = { ...current };
        delete next[slot.key];
        return next;
      });
      return;
    }
    setSourcesBusy(slot.key);
    setError(null);
    try {
      const response = await api.getAssetSources(slot.label || slot.word);
      setManualSources((current) => ({ ...current, [slot.key]: response.manual }));
    } catch (e) {
      setError(errorMessage(e, 'Could not load the other asset sources.'));
    } finally {
      setSourcesBusy(null);
    }
  }

  async function confirm(): Promise<void> {
    if (slots.length === 0 || confirmedCount !== slots.length) {
      setError('Choose one picture for every item first — nothing renders on an automatic guess.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const payload: JobAssetPick[] = slots.map((slot) => ({
        key: slot.key,
        assetId: picks[slot.key] ?? null,
      }));
      await api.saveJobAssetPicks(jobId, payload);
      onConfirmed();
    } catch (e) {
      setError(errorMessage(e, 'Could not confirm the artwork.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="card card--accent">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' }}>
        <div className="grow">
          <h2 style={{ fontSize: 18, fontWeight: 750, color: 'var(--text)', margin: '0 0 6px' }}>
            Confirm the artwork
          </h2>
          <p style={{ color: 'var(--muted)', fontSize: 12.5, lineHeight: 1.65, margin: 0 }}>
            The storyboard is ready, so these are the exact pictures this video needs. Every item is
            selected: change any of them, then confirm. The chosen file is copied into the job folder;
            a built-in icon stays a drawn glyph.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <span className="chip chip--accent">{confirmedCount}/{slots.length} selected</span>
          <span className="chip chip--plain">{fileCandidates} picture{fileCandidates === 1 ? '' : 's'}</span>
          <span className="chip chip--plain">{builtinChoices} built-in</span>
        </div>
      </div>

      {loading && (
        <p className="tiny" style={{ margin: '14px 0 0' }}>
          ⏳ Loading the pictures for this storyboard…
        </p>
      )}

      {error && (
        <div className="error-notice" style={{ marginTop: 14, marginBottom: 0 }} role="alert">
          <span className="error-notice-message">{error}</span>
        </div>
      )}

      {!loading && options?.scenes.map((scene, sceneIndex) => (
        <div key={scene.sceneId} className="scene-card">
          <div className="scene-head">
            <span className="badge badge--accent">Scene {sceneIndex + 1}</span>
            <span className="scene-caption">{scene.caption}</span>
          </div>

          {scene.slots.length === 0 && (
            <p className="tiny" style={{ margin: 0 }}>This scene has no picture to choose.</p>
          )}

          {scene.slots.map((slot) => {
            const selectedId = picks[slot.key] ?? null;
            const isBuiltin = selectedId === null;
            return (
              <div key={slot.key} className="slot">
                <div className="slot-head">
                  <div className="slot-title">
                    <span className="chip chip--accent" style={{ padding: '3px 9px', fontSize: 10 }}>
                      {slot.word}
                    </span>
                    <span className="slot-label">{slot.label}</span>
                  </div>
                  {selectedId ? (
                    <span className="badge badge--accent">Picture</span>
                  ) : (
                    <span className="badge badge--ok">Built-in</span>
                  )}
                </div>
                <p className="slot-why">{slot.why}</p>

                <div className="tile-grid">
                  {slot.candidates.map((candidate, candidateIndex) => {
                    const isSelected = selectedId === candidate.id;
                    return (
                      <button
                        key={candidate.id}
                        type="button"
                        onClick={() => choose(slot, candidate.id)}
                        disabled={saving}
                        aria-pressed={isSelected}
                        title={`${slot.label} option ${candidateIndex + 1} — ${candidate.id}${candidate.license ? ` · ${candidate.provider ?? candidate.source} · ${candidate.license}` : ''}`}
                        className={`tile${isSelected ? ' is-selected' : ''}`}
                      >
                        <span className="tile-media">
                          <img
                            src={candidate.previewUrl}
                            alt={`${slot.label} option ${candidateIndex + 1}`}
                            loading="lazy"
                          />
                        </span>
                        <span className="tile-cap">
                          {isSelected ? '✓ Selected' : `Option ${candidateIndex + 1}`}
                          {candidate.id === slot.autoAssetId ? ' · auto' : ''}
                          {candidate.license && (
                            <span className="tiny" style={{ display: 'block', marginTop: 2 }}>
                              {candidate.provider ?? candidate.source} · {candidate.license}
                              {candidate.attributionRequired ? ' · credit required' : ''}
                            </span>
                          )}
                        </span>
                      </button>
                    );
                  })}

                  <button
                    type="button"
                    onClick={() => choose(slot, null)}
                    disabled={saving}
                    aria-pressed={isBuiltin}
                    title={`Built-in icon: ${slot.icon}`}
                    className={`tile${isBuiltin ? ' is-selected' : ''}`}
                  >
                    <span className="tile-media">
                      <svg viewBox="0 0 100 100" role="img" aria-label={`Built-in ${slot.icon} icon`}>
                        {glyphFor(slot.icon)}
                      </svg>
                    </span>
                    <span className="tile-cap">
                      {isBuiltin ? '✓ Built-in icon' : `Built-in · ${slot.icon}`}
                    </span>
                  </button>
                </div>

                {providerOptions.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, margin: '8px 0', alignItems: 'center' }}>
                    <span className="tiny">Sources:</span>
                    {providerOptions.map((source) => (
                      <label key={source.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
                        <input
                          type="checkbox"
                          checked={selectedProviders.includes(source.id)}
                          onChange={(event) => {
                            setSelectedProviders((current) =>
                              event.target.checked
                                ? [...current, source.id]
                                : current.filter((id) => id !== source.id),
                            );
                          }}
                        />
                        {source.label ?? source.id}
                      </label>
                    ))}
                  </div>
                )}

                <div className="search-row">
                  <input
                    value={queries[slot.key] ?? ''}
                    onChange={(event) => {
                      const value = event.target.value;
                      setQueries((current) => ({ ...current, [slot.key]: value }));
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        void search(slot);
                      }
                    }}
                    placeholder="Search the artwork library for something better…"
                    aria-label={`Search artwork for ${slot.label}`}
                  />
                  <button
                    type="button"
                    onClick={() => void search(slot)}
                    disabled={searching === slot.key || (queries[slot.key] ?? '').trim().length < 2}
                    className="btn btn--secondary btn--small"
                  >
                    {searching === slot.key ? '⏳ Searching…' : '🔍 Search'}
                  </button>
                  <button
                    type="button"
                    onClick={() => document.getElementById(`upload-${slot.key}`)?.click()}
                    disabled={uploading === slot.key || saving}
                    className="btn btn--secondary btn--small"
                  >
                    {uploading === slot.key ? '⏳ Uploading…' : '⬆ Upload your own'}
                  </button>
                  <input
                    id={`upload-${slot.key}`}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/svg+xml"
                    style={{ display: 'none' }}
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      if (file) void uploadFile(slot, file);
                      event.target.value = '';
                    }}
                  />
                </div>

                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
                  <button
                    type="button"
                    onClick={() => void toggleSources(slot)}
                    disabled={sourcesBusy === slot.key}
                    className="btn btn--secondary btn--small"
                  >
                    {sourcesBusy === slot.key
                      ? '⏳ Loading sources…'
                      : manualSources[slot.key]
                        ? 'Hide other sources'
                        : '🌐 Browse other sources'}
                  </button>
                  <span className="tiny">Sites without a public API — open, choose and download manually.</span>
                </div>

                {manualSources[slot.key] && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
                    {manualSources[slot.key]!.map((source) => (
                      <a
                        key={source.id}
                        href={source.searchUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="chip chip--plain"
                        title={`${source.license}${source.note ? ` — ${source.note}` : ''}`}
                      >
                        {source.name} ↗
                      </a>
                    ))}
                  </div>
                )}

                {searched[slot.key] !== undefined && (
                  results[slot.key]?.length ? (
                    <div style={{ marginTop: 10 }}>
                      <div className="result-note">
                        Library results for “{searched[slot.key]}” — click one to use it
                      </div>
                      <div className="tile-grid">
                        {results[slot.key]!.map((candidate) => {
                          const isSelected = selectedId === candidate.id;
                          return (
                            <button
                              key={candidate.id}
                              type="button"
                              onClick={() => choose(slot, candidate.id)}
                              disabled={saving}
                              aria-pressed={isSelected}
                              title={`${candidate.id} — ${candidate.note ?? candidate.source}`}
                              className={`tile${isSelected ? ' is-selected' : ''}`}
                            >
                              <span className="tile-media">
                                <img src={candidate.previewUrl} alt={`${slot.label} search result`} loading="lazy" />
                              </span>
                              <span className="tile-cap">
                                {isSelected ? '✓ Selected' : candidate.note ?? candidate.source}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ) : (
                    <p className="tiny" style={{ margin: '8px 0 0' }}>
                      No library file matches “{searched[slot.key]}”.
                    </p>
                  )
                )}
              </div>
            );
          })}
        </div>
      ))}

      {!loading && options && slots.length === 0 && (
        <p className="tiny" style={{ margin: '14px 0 0' }}>This storyboard has no artwork slots.</p>
      )}

      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center', marginTop: 20 }}>
        <button
          type="button"
          onClick={() => void confirm()}
          disabled={saving || loading || confirmedCount !== slots.length || slots.length === 0}
          aria-busy={saving}
          className="btn btn--primary"
        >
          {saving ? '⏳ Confirming…' : `Confirm ${slots.length} choice${slots.length === 1 ? '' : 's'} & render`}
        </button>
        <span className="tiny">Waits 30 min, then renders the automatic choices.</span>
      </div>
    </section>
  );
}
