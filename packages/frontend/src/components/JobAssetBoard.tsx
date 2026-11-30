import React, { useEffect, useState } from 'react';
import type {
  AssetChoiceCandidate,
  AssetChoiceSlot,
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
      const found = await api.searchArtwork(query);
      setResults((current) => ({ ...current, [slot.key]: found }));
      setSearched((current) => ({ ...current, [slot.key]: query }));
    } catch (e) {
      setError(errorMessage(e, 'Could not search the artwork library.'));
    } finally {
      setSearching(null);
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
    <section style={card}>
      <h2 style={{ fontSize: 16, fontWeight: 800, color: '#e0e0f0', margin: '0 0 4px' }}>
        Confirm the artwork
      </h2>
      <p style={{ color: '#8f8faa', fontSize: 12, lineHeight: 1.6, margin: '0 0 6px' }}>
        The storyboard is ready, so these are the exact pictures this video needs. Every item is
        selected: change any of them, then confirm. The chosen file is copied into the job folder;
        a built-in icon stays a drawn glyph.
      </p>
      <p style={{ color: '#8fb4ff', fontSize: 11, fontWeight: 700, margin: '0 0 4px' }}>
        {confirmedCount}/{slots.length} selected · {fileCandidates} picture{fileCandidates === 1 ? '' : 's'} ·{' '}
        {builtinChoices} built-in icon{builtinChoices === 1 ? '' : 's'}
      </p>

      {loading && (
        <p style={{ color: '#77778f', fontSize: 12, margin: '12px 0 0' }}>
          ⏳ Loading the pictures for this storyboard…
        </p>
      )}

      {error && <p style={{ color: '#e07a7a', fontSize: 12, margin: '10px 0' }}>{error}</p>}

      {!loading && options?.scenes.map((scene, sceneIndex) => (
        <div key={scene.sceneId} style={sceneCard}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', marginBottom: 8 }}>
            <span style={sceneBadge}>Scene {sceneIndex + 1}</span>
            <span style={{ color: '#b8b8cc', fontSize: 12, lineHeight: 1.5 }}>{scene.caption}</span>
          </div>

          {scene.slots.length === 0 && (
            <p style={{ color: '#666', fontSize: 12, margin: 0 }}>
              This scene has no picture to choose.
            </p>
          )}

          {scene.slots.map((slot) => {
            const selectedId = picks[slot.key] ?? null;
            const isBuiltin = selectedId === null;
            return (
              <div key={slot.key} style={slotRow}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                    <span style={wordChip}>{slot.word}</span>
                    <span style={{ color: '#d8d8e8', fontSize: 12, fontWeight: 700 }}>
                      {slot.label}
                    </span>
                  </div>
                  {selectedId ? (
                    <span style={fileBadge}>PICTURE</span>
                  ) : (
                    <span style={glyphBadge}>BUILT-IN</span>
                  )}
                </div>
                <p style={{ color: '#77778f', fontSize: 11, margin: '4px 0 8px' }}>{slot.why}</p>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(84px, 1fr))', gap: 8 }}>
                  {slot.candidates.map((candidate, candidateIndex) => {
                    const isSelected = selectedId === candidate.id;
                    return (
                      <button
                        key={candidate.id}
                        type="button"
                        onClick={() => choose(slot, candidate.id)}
                        disabled={saving}
                        aria-pressed={isSelected}
                        title={`${slot.label} option ${candidateIndex + 1} — ${candidate.id}`}
                        style={{
                          ...candidateTile,
                          borderColor: isSelected ? '#4A90D9' : '#2a2a44',
                          backgroundColor: isSelected ? '#16233a' : '#0f0f1e',
                        }}
                      >
                        <img
                          src={candidate.previewUrl}
                          alt={`${slot.label} option ${candidateIndex + 1}`}
                          loading="lazy"
                          style={{ width: '100%', height: 64, objectFit: 'contain', display: 'block' }}
                        />
                        <span style={candidateCaption(isSelected)}>
                          {isSelected ? '✓ Selected' : `Option ${candidateIndex + 1}`}
                          {candidate.id === slot.autoAssetId ? ' · auto' : ''}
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
                    style={{
                      ...candidateTile,
                      borderColor: isBuiltin ? '#8f7be0' : '#2a2a44',
                      backgroundColor: isBuiltin ? '#1c1830' : '#0f0f1e',
                    }}
                  >
                    <svg
                      viewBox="0 0 100 100"
                      role="img"
                      aria-label={`Built-in ${slot.icon} icon`}
                      style={{ width: '100%', height: 64, display: 'block' }}
                    >
                      {glyphFor(slot.icon)}
                    </svg>
                    <span style={candidateCaption(isBuiltin)}>
                      {isBuiltin ? '✓ Built-in icon' : `Built-in · ${slot.icon}`}
                    </span>
                  </button>
                </div>

                <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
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
                    style={searchInput}
                  />
                  <button
                    type="button"
                    onClick={() => void search(slot)}
                    disabled={searching === slot.key || (queries[slot.key] ?? '').trim().length < 2}
                    style={{
                      ...searchButton,
                      opacity: (queries[slot.key] ?? '').trim().length < 2 ? 0.5 : 1,
                    }}
                  >
                    {searching === slot.key ? '⏳ Searching…' : '🔍 Search'}
                  </button>
                </div>

                {searched[slot.key] !== undefined && (
                  results[slot.key]?.length ? (
                    <div style={{ marginTop: 8 }}>
                      <div style={{ fontSize: 10, color: '#77778f', marginBottom: 4 }}>
                        Library results for “{searched[slot.key]}” — click one to use it
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(84px, 1fr))', gap: 8 }}>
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
                              style={{
                                ...candidateTile,
                                borderColor: isSelected ? '#4A90D9' : '#2a2a44',
                                backgroundColor: isSelected ? '#16233a' : '#0f0f1e',
                              }}
                            >
                              <img
                                src={candidate.previewUrl}
                                alt={`${slot.label} search result`}
                                loading="lazy"
                                style={{ width: '100%', height: 64, objectFit: 'contain', display: 'block' }}
                              />
                              <span style={candidateCaption(isSelected)}>
                                {isSelected ? '✓ Selected' : candidate.note ?? candidate.source}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ) : (
                    <p style={{ color: '#77778f', fontSize: 11, margin: '6px 0 0' }}>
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
        <p style={{ color: '#666', fontSize: 12, margin: '12px 0 0' }}>
          This storyboard has no artwork slots.
        </p>
      )}

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginTop: 16 }}>
        <button
          type="button"
          onClick={() => void confirm()}
          disabled={saving || loading || confirmedCount !== slots.length || slots.length === 0}
          aria-busy={saving}
          style={{
            padding: '11px 20px',
            borderRadius: 8,
            border: 'none',
            backgroundColor: confirmedCount === slots.length && slots.length > 0 ? '#4A90D9' : '#23233c',
            color: confirmedCount === slots.length && slots.length > 0 ? '#fff' : '#6a6a85',
            fontSize: 14,
            fontWeight: 700,
            cursor: confirmedCount === slots.length && slots.length > 0 ? 'pointer' : 'not-allowed',
          }}
        >
          {saving ? '⏳ Confirming…' : `Confirm ${slots.length} choice${slots.length === 1 ? '' : 's'} & render`}
        </button>
        <span style={{ color: '#666', fontSize: 11 }}>
          Waits 30 min, then renders the automatic choices.
        </span>
      </div>
    </section>
  );
}

const card: React.CSSProperties = {
  backgroundColor: '#16162a',
  border: '1px solid #2a2a44',
  borderRadius: 12,
  padding: 16,
  marginBottom: 20,
};
const sceneCard: React.CSSProperties = {
  marginTop: 14,
  padding: 12,
  borderRadius: 10,
  backgroundColor: '#111124',
  border: '1px solid #24243c',
};
const slotRow: React.CSSProperties = {
  marginTop: 10,
  padding: 10,
  borderRadius: 9,
  backgroundColor: '#0f0f1e',
  border: '1px solid #24243c',
};
const sceneBadge: React.CSSProperties = {
  padding: '2px 7px',
  borderRadius: 999,
  backgroundColor: '#4A90D920',
  color: '#8fb4ff',
  fontSize: 10,
  fontWeight: 700,
  whiteSpace: 'nowrap',
};
const wordChip: React.CSSProperties = {
  padding: '2px 7px',
  borderRadius: 6,
  backgroundColor: '#8f7be020',
  color: '#c0b1ff',
  fontSize: 10,
  fontWeight: 700,
  border: '1px solid #8f7be055',
};
const fileBadge: React.CSSProperties = {
  color: '#4A90D9',
  border: '1px solid #4A90D9',
  borderRadius: 4,
  padding: '1px 5px',
  fontSize: 9,
  fontWeight: 700,
  height: 'fit-content',
};
const glyphBadge: React.CSSProperties = {
  color: '#b8a6ff',
  border: '1px solid #8f7be0',
  borderRadius: 4,
  padding: '1px 5px',
  fontSize: 9,
  fontWeight: 700,
  height: 'fit-content',
};
const searchInput: React.CSSProperties = {
  flex: '1 1 220px',
  minWidth: 180,
  padding: '7px 10px',
  borderRadius: 7,
  border: '1px solid #2a2a44',
  backgroundColor: '#0b0b16',
  color: '#d8d8e8',
  fontSize: 11,
};
const searchButton: React.CSSProperties = {
  padding: '7px 12px',
  borderRadius: 7,
  border: '1px solid #3a3a5a',
  backgroundColor: '#1e1e36',
  color: '#a0a0c0',
  fontSize: 11,
  fontWeight: 700,
  cursor: 'pointer',
};
const candidateTile: React.CSSProperties = {
  padding: 6,
  borderRadius: 9,
  border: '1px solid #2a2a44',
  cursor: 'pointer',
  textAlign: 'left',
};
function candidateCaption(selected: boolean): React.CSSProperties {
  return {
    color: selected ? '#8fb4ff' : '#77778f',
    fontSize: 10,
    marginTop: 4,
    display: 'block',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  };
}
