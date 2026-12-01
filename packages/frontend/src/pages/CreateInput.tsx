import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { LANGUAGES, defaultVoiceFor } from '@edumotion/shared';
import { api } from '../api/client.js';
import { useProjectStore } from '../store/projectStore.js';
import { ErrorNotice, errorMessage } from '../components/Feedback.js';

export function CreateInput(): React.ReactElement {
  const navigate = useNavigate();
  const {
    mode, topic, ownScriptContent, ownScriptMode, videoConfig,
    setMode, setTopic, setOwnScript, setOwnScriptMode, setScript, setVideoConfig,
  } = useProjectStore();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeMode = mode ?? 'topic';
  const language = LANGUAGES.find((entry) => entry.code === videoConfig.language) ?? LANGUAGES[0];
  const marathi = language.code === 'mr';
  const ownWordCount = ownScriptContent.trim()
    ? ownScriptContent.split(/\s+/).filter(Boolean).length
    : 0;

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (loading) return;

    if (activeMode === 'topic' && !topic.trim()) {
      setError('Please enter a topic.');
      return;
    }
    if (activeMode === 'own-script' && !ownScriptContent.trim()) {
      setError('Please enter your script.');
      return;
    }

    setError(null);
    setLoading(true);
    try {
      let script;
      if (activeMode === 'topic') {
        script = await api.generateScript(topic.trim(), videoConfig.duration, language.code);
      } else {
        script = await api.validateScript(ownScriptContent.trim(), ownScriptMode, language.code);
      }
      setScript(script);
      navigate('/script');
    } catch (e) {
      setError(errorMessage(e, 'Failed to process script'));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <span className="badge badge--accent">Step 1 of 3</span>
          <h1 className="page-title" style={{ marginTop: 10 }}>Create Video</h1>
          <p className="page-subtitle">Start from a topic or bring your own narration script.</p>
        </div>
      </header>

      <form onSubmit={(event) => void handleSubmit(event)}>
        {/* Language */}
        <div className="card">
          <div className="field">
            <span className="field-label">Video language</span>
            <div className="segmented">
              {LANGUAGES.map((entry) => (
                <button
                  key={entry.code}
                  type="button"
                  onClick={() => setVideoConfig({
                    language: entry.code,
                    // The voice has to be able to speak the script; an English
                    // voice reading Marathi produces gibberish audio.
                    voice: defaultVoiceFor(entry.code),
                  })}
                  disabled={loading}
                  aria-pressed={language.code === entry.code}
                  className={`segment${language.code === entry.code ? ' is-active' : ''}`}
                >
                  {entry.nativeLabel}
                  {entry.code === 'mr' ? ' · Marathi' : ''}
                </button>
              ))}
            </div>
            <p className="field-hint">
              Script, narration and on-screen text will all be in {language.nativeLabel}.
            </p>
          </div>

          {/* Mode Toggle */}
          <div className="field">
            <span className="field-label">Source</span>
            <div className="segmented">
              {(['topic', 'own-script'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMode(m)}
                  aria-pressed={activeMode === m}
                  className={`segment segment--solid${activeMode === m ? ' is-active' : ''}`}
                >
                  {m === 'topic' ? '💡 Generate from Topic' : '📝 Use My Script'}
                </button>
              ))}
            </div>
          </div>

          {activeMode === 'topic' ? (
            <div className="field" style={{ marginBottom: 0 }}>
              <label htmlFor="video-topic" className="field-label">Educational topic</label>
              <input
                id="video-topic"
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                placeholder={marathi
                  ? 'उदा. प्रकाशसंश्लेषण कसे होते?'
                  : 'e.g. How does photosynthesis work?'}
                disabled={loading}
              />
              <p className="field-hint">
                AI will write a {videoConfig.duration}-second {language.nativeLabel} educational
                script based on this topic.
              </p>
            </div>
          ) : (
            <div className="field" style={{ marginBottom: 0 }}>
              <div className="tabs">
                {(['preserve', 'improve'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setOwnScriptMode(m)}
                    aria-pressed={ownScriptMode === m}
                    className={`tab${ownScriptMode === m ? ' is-active' : ''}`}
                  >
                    {m === 'preserve' ? '🔒 Preserve (fix only)' : '✨ Improve (rewrite)'}
                  </button>
                ))}
              </div>
              <label htmlFor="own-script" className="field-label">Your narration script</label>
              <textarea
                id="own-script"
                value={ownScriptContent}
                onChange={(e) => setOwnScript(e.target.value)}
                rows={10}
                placeholder={marathi
                  ? 'तुमची मराठी स्क्रिप्ट येथे पेस्ट करा…'
                  : 'Paste your educational script here…'}
                disabled={loading}
                style={{ resize: 'vertical', lineHeight: 1.7 }}
              />
              <p className="field-hint">
                {ownWordCount} {ownWordCount === 1 ? 'word' : 'words'}
              </p>
            </div>
          )}
        </div>

        {error && <ErrorNotice message={error} />}

        <button
          type="submit"
          disabled={loading}
          aria-busy={loading}
          className="btn btn--primary btn--block"
          style={{ marginTop: 20 }}
        >
          {loading
            ? '⏳ Processing…'
            : activeMode === 'topic'
              ? '✨ Generate Script'
              : '→ Continue'}
        </button>

        {loading && (
          <p className="tiny center" style={{ marginTop: 10 }}>
            This can take a little while while the local model writes and checks the script.
          </p>
        )}
      </form>
    </div>
  );
}
