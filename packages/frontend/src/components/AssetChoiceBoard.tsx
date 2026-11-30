import React, { useEffect, useState } from 'react';
import type {
  AssetChoiceCandidate,
  AssetChoiceSlot,
  ScriptAssetOptions,
  ScriptAssetPick,
} from '@edumotion/shared';
import { api } from '../api/client.js';
import { errorMessage } from './Feedback.js';

interface Props {
  scriptId: string;
  disabled?: boolean;
}

/**
 * Artwork picker shown before the script is approved.
 *
 * Every scene names the pictures it needs (its caption words), and each picture
 * is offered as three real candidates from the artwork library. Picks are saved
 * immediately, so approving the script carries them into the render.
 */
export function AssetChoiceBoard({ scriptId, disabled = false }: Props): React.ReactElement {
  const [options, setOptions] = useState<ScriptAssetOptions | null>(null);
  const [picks, setPicks] = useState<Record<string, ScriptAssetPick>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedCount, setSavedCount] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setOptions(null);
    void api.getScriptAssetOptions(scriptId)
      .then((next) => {
        if (cancelled) return;
        setOptions(next);
        const byKey: Record<string, ScriptAssetPick> = {};
        for (const pick of next.picks) byKey[pick.key] = pick;
        setPicks(byKey);
      })
      .catch((e) => {
        if (!cancelled) setError(errorMessage(e, 'Could not load artwork options.'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [scriptId]);

  const slots: AssetChoiceSlot[] = options?.scenes.flatMap((scene) => scene.slots) ?? [];
  const chosen = slots.filter((slot) => picks[slot.key]).length;

  async function persist(next: Record<string, ScriptAssetPick>): Promise<void> {
    setPicks(next);
    setSaving(true);
    setError(null);
    try {
      const saved = await api.saveScriptAssetPicks(scriptId, Object.values(next));
      setSavedCount(saved.length);
    } catch (e) {
      setError(errorMessage(e, 'Could not save the artwork choice.'));
    } finally {
      setSaving(false);
    }
  }

  function choose(slot: AssetChoiceSlot, candidate: AssetChoiceCandidate): void {
    if (disabled) return;
    void persist({
      ...picks,
      [slot.key]: {
        key: slot.key,
        label: slot.label,
        icon: slot.icon,
        word: slot.word,
        assetId: candidate.id,
      },
    });
  }

  function clear(slot: AssetChoiceSlot): void {
    if (disabled) return;
    const next = { ...picks };
    delete next[slot.key];
    void persist(next);
  }

  return (
    <section style={card}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16 }}>
        <div>
          <h2 style={{ fontSize: 15, fontWeight: 700, color: '#e0e0f0', marginBottom: 4 }}>
            Scene artwork
          </h2>
          <p style={{ color: '#8f8faa', fontSize: 12, lineHeight: 1.6, margin: 0 }}>
            Each scene needs a few pictures. Pick which one to use for every word below; anything
            left unpicked uses the best automatic match.
          </p>
        </div>
        {slots.length > 0 && (
          <span style={{ color: '#8fb4ff', fontSize: 11, fontWeight: 700, whiteSpace: 'nowrap' }}>
            {chosen}/{slots.length} picked
          </span>
        )}
      </div>

      {loading && (
        <p style={{ color: '#77778f', fontSize: 12, margin: '14px 0 0' }}>
          ⏳ Finding artwork for your scenes… the first search can take a moment.
        </p>
      )}

      {error && (
        <div style={{ marginTop: 12 }}>
          <p style={{ color: '#e07a7a', fontSize: 12, margin: '0 0 8px' }}>{error}</p>
          <button
            type="button"
            onClick={() => {
              setLoading(true);
              setError(null);
              void api.getScriptAssetOptions(scriptId)
                .then((next) => {
                  setOptions(next);
                  const byKey: Record<string, ScriptAssetPick> = {};
                  for (const pick of next.picks) byKey[pick.key] = pick;
                  setPicks(byKey);
                })
                .catch((e) => setError(errorMessage(e, 'Could not load artwork options.')))
                .finally(() => setLoading(false));
            }}
            style={retryButton}
          >
            Try again
          </button>
        </div>
      )}

      {saving && <p style={{ color: '#77778f', fontSize: 11, margin: '10px 0 0' }}>Saving…</p>}
      {!saving && savedCount > 0 && !error && (
        <p style={{ color: '#6f9a6f', fontSize: 11, margin: '10px 0 0' }}>
          ✓ {savedCount} artwork choice{savedCount === 1 ? '' : 's'} saved
        </p>
      )}

      {!loading && options && options.scenes.length === 0 && (
        <p style={{ color: '#666', fontSize: 12, margin: '12px 0 0' }}>
          No artwork slots for this script yet.
        </p>
      )}

      {!loading && options?.scenes.map((scene, sceneIndex) => (
        <div key={scene.sceneId} style={sceneCard}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', marginBottom: 10 }}>
            <span style={sceneBadge}>Scene {sceneIndex + 1}</span>
            <span style={{ color: '#b8b8cc', fontSize: 12, lineHeight: 1.5 }}>{scene.caption}</span>
          </div>

          {scene.slots.length === 0 && (
            <p style={{ color: '#666', fontSize: 12, margin: 0 }}>
              This scene is too short to need a specific picture.
            </p>
          )}

          {scene.slots.map((slot) => {
            const selected = picks[slot.key];
            return (
              <div key={slot.key} style={slotRow}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                    <span style={wordChip}>{slot.word}</span>
                    <span style={{ color: '#d8d8e8', fontSize: 12, fontWeight: 700 }}>{slot.label}</span>
                  </div>
                  {selected && (
                    <button
                      type="button"
                      onClick={() => clear(slot)}
                      disabled={disabled || saving}
                      style={clearButton}
                    >
                      Clear
                    </button>
                  )}
                </div>
                <p style={{ color: '#77778f', fontSize: 11, margin: '4px 0 8px' }}>{slot.why}</p>

                {slot.candidates.length > 0 ? (
                  <div style={{ display: 'grid', gridTemplateColumns: `repeat(${Math.min(3, slot.candidates.length)}, 1fr)`, gap: 8 }}>
                    {slot.candidates.map((candidate, candidateIndex) => {
                      const isSelected = selected?.assetId === candidate.id;
                      return (
                        <button
                          key={candidate.id}
                          type="button"
                          onClick={() => choose(slot, candidate)}
                          disabled={disabled || saving}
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
                          <span style={{ color: isSelected ? '#8fb4ff' : '#77778f', fontSize: 10, marginTop: 4, display: 'block' }}>
                            {isSelected ? '✓ Selected' : `Option ${candidateIndex + 1} · ${candidate.source}`}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <p style={{ color: '#c9a227', fontSize: 11, margin: 0 }}>
                    No artwork found for “{slot.word}” — a built-in icon will be used.
                  </p>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </section>
  );
}

const card: React.CSSProperties = { backgroundColor: '#16162a', border: '1px solid #2a2a44', borderRadius: 12, padding: 16, marginBottom: 20 };
const sceneCard: React.CSSProperties = { marginTop: 14, padding: 12, borderRadius: 10, backgroundColor: '#111124', border: '1px solid #24243c' };
const slotRow: React.CSSProperties = { marginTop: 10, padding: 10, borderRadius: 9, backgroundColor: '#0f0f1e', border: '1px solid #24243c' };
const sceneBadge: React.CSSProperties = { padding: '2px 7px', borderRadius: 999, backgroundColor: '#4A90D920', color: '#8fb4ff', fontSize: 10, fontWeight: 700, whiteSpace: 'nowrap' };
const wordChip: React.CSSProperties = { padding: '2px 7px', borderRadius: 6, backgroundColor: '#8f7be020', color: '#c0b1ff', fontSize: 10, fontWeight: 700, border: '1px solid #8f7be055' };
const candidateTile: React.CSSProperties = { padding: 6, borderRadius: 9, border: '1px solid #2a2a44', cursor: 'pointer', textAlign: 'left' };
const clearButton: React.CSSProperties = { padding: 0, border: 'none', background: 'transparent', color: '#e07a7a', fontSize: 10, cursor: 'pointer' };
const retryButton: React.CSSProperties = { padding: '6px 10px', borderRadius: 7, backgroundColor: '#1e1e36', color: '#a0a0c0', border: '1px solid #3a3a5a', fontSize: 11, fontWeight: 700, cursor: 'pointer' };
