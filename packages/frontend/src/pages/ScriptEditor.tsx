import React, { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import type { ScriptAsset, ScriptAssetUpload } from '@edumotion/shared';
import { api } from '../api/client.js';
import { useProjectStore } from '../store/projectStore.js';
import { ErrorNotice, errorMessage } from '../components/Feedback.js';

const MAX_SCRIPT_ASSETS = 6;
const MAX_SOURCE_BYTES = 15 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

/**
 * Compress in the browser before upload. The server accepts a bounded base64
 * JSON payload, so the user's full-resolution camera photo never has to cross
 * the wire.
 */
async function prepareImage(file: File): Promise<ScriptAssetUpload> {
  if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
    throw new Error(`${file.name}: use PNG, JPEG, or WebP images.`);
  }
  if (file.size > MAX_SOURCE_BYTES) {
    throw new Error(`${file.name}: image is larger than 15 MB.`);
  }

  const bitmap = await createImageBitmap(file);
  try {
    const maxDimension = 1280;
    const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error(`${file.name}: could not prepare the image.`);
    context.drawImage(bitmap, 0, 0, width, height);

    let dataUrl = canvas.toDataURL('image/webp', 0.82);
    let mimeType: ScriptAssetUpload['mimeType'] = 'image/webp';
    if (!dataUrl.startsWith('data:image/webp')) {
      dataUrl = canvas.toDataURL('image/jpeg', 0.85);
      mimeType = 'image/jpeg';
    }
    return { name: file.name, mimeType, dataUrl, width, height };
  } finally {
    bitmap.close();
  }
}

export function ScriptEditor(): React.ReactElement {
  const navigate = useNavigate();
  const { script, updateScriptContent, setScript } = useProjectStore();
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [assets, setAssets] = useState<ScriptAsset[]>([]);
  const [assetBusy, setAssetBusy] = useState(false);
  const [assetError, setAssetError] = useState<string | null>(null);

  useEffect(() => {
    if (!script) return;
    let cancelled = false;
    setAssets([]);
    setAssetError(null);
    void api.listScriptAssets(script.scriptId)
      .then((next) => {
        if (!cancelled) setAssets(next);
      })
      .catch((e) => {
        if (!cancelled) setAssetError(errorMessage(e, 'Could not load uploaded images.'));
      });
    return () => { cancelled = true; };
  }, [script?.scriptId]);

  if (!script) return <Navigate to="/create" replace />;

  const wordCount = script.content.split(/\s+/).filter(Boolean).length;
  const estDuration = (wordCount / 2.5).toFixed(0);
  const canApprove = script.content.trim().length > 0 && !loading && !assetBusy;

  async function handleRegenerate(mode: 'improve' | 'preserve'): Promise<void> {
    setError(null);
    setLoading('rewriting');
    try {
      const updated = await api.rewriteScript(script!.scriptId, mode);
      setScript(updated);
    } catch (e) {
      setError(errorMessage(e, 'Rewrite failed'));
    } finally {
      setLoading(null);
    }
  }

  async function handleApprove(): Promise<void> {
    setError(null);
    setLoading('approving');
    try {
      await api.approveScript(script!.scriptId, script!.content);
      navigate('/configure');
    } catch (e) {
      setError(errorMessage(e, 'Approval failed'));
    } finally {
      setLoading(null);
    }
  }

  async function handleAssetFiles(event: React.ChangeEvent<HTMLInputElement>): Promise<void> {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (files.length === 0) return;
    if (assets.length + files.length > MAX_SCRIPT_ASSETS) {
      setAssetError(`You can attach up to ${MAX_SCRIPT_ASSETS} images.`);
      return;
    }

    setAssetBusy(true);
    setAssetError(null);
    try {
      const uploads: ScriptAssetUpload[] = [];
      for (const file of files) uploads.push(await prepareImage(file));
      const next = await api.uploadScriptAssets(script!.scriptId, uploads);
      setAssets(next);
    } catch (e) {
      setAssetError(errorMessage(e, 'Image upload failed.'));
    } finally {
      setAssetBusy(false);
    }
  }

  async function handleRemoveAsset(assetId: string): Promise<void> {
    setAssetBusy(true);
    setAssetError(null);
    try {
      await api.deleteScriptAsset(script!.scriptId, assetId);
      setAssets((current) => current.filter((asset) => asset.id !== assetId));
    } catch (e) {
      setAssetError(errorMessage(e, 'Could not remove that image.'));
    } finally {
      setAssetBusy(false);
    }
  }

  return (
    <div className="page page--wide">
      <header className="page-head">
        <div>
          <span className="badge badge--accent">Step 2 of 3</span>
          <h1 className="page-title" style={{ marginTop: 10 }}>Review Script</h1>
          <p className="page-subtitle">Edit the script below, then approve it to continue.</p>
        </div>
        <Link to="/create" className="page-link">← Start over</Link>
      </header>

      <div className="card">
        <label htmlFor="script-content" className="sr-only">Narration script</label>
        <textarea
          id="script-content"
          value={script.content}
          onChange={(e) => updateScriptContent(e.target.value)}
          rows={16}
          disabled={!!loading}
          style={{ resize: 'vertical', lineHeight: 1.8, fontSize: 15 }}
        />

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 12 }}>
          <div style={{ display: 'flex', gap: 8 }}>
            <span className="chip chip--plain">{wordCount} words</span>
            <span className="chip chip--plain">~{estDuration}s estimated</span>
          </div>
        </div>
      </div>

      <section className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' }}>
          <div className="grow">
            <h2 style={{ fontSize: 15, fontWeight: 700, color: 'var(--text)', marginBottom: 4 }}>
              Your images <span style={{ color: 'var(--dim)', fontWeight: 500 }}>(optional)</span>
            </h2>
            <p className="field-hint" style={{ marginTop: 0 }}>
              Add PNG, JPEG, or WebP images you want the video to use. Multiple images are supported.
              They will only appear in scenes where their content matches; they are analyzed once when the
              storyboard is planned.
            </p>
          </div>
          <label
            htmlFor="script-assets"
            className="btn btn--secondary btn--small"
            style={{
              opacity: assetBusy || assets.length >= MAX_SCRIPT_ASSETS ? 0.45 : 1,
              pointerEvents: assetBusy || assets.length >= MAX_SCRIPT_ASSETS ? 'none' : 'auto',
            }}
          >
            {assetBusy ? '⏳ Uploading…' : '+ Add images'}
          </label>
          <input
            id="script-assets"
            type="file"
            accept="image/png,image/jpeg,image/webp"
            multiple
            onChange={(event) => void handleAssetFiles(event)}
            disabled={assetBusy || assets.length >= MAX_SCRIPT_ASSETS}
            style={{ display: 'none' }}
          />
        </div>

        {assetError && <p style={{ color: 'var(--bad)', fontSize: 12, marginTop: 10 }}>{assetError}</p>}

        {assets.length > 0 ? (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))', gap: 10, marginTop: 16 }}>
            {assets.map((asset) => (
              <div key={asset.id} className="tile" style={{ cursor: 'default' }}>
                <div className="tile-media" style={{ height: 84 }}>
                  <img
                    src={asset.previewUrl}
                    alt={asset.caption ?? asset.fileName}
                    style={{ objectFit: 'cover' }}
                  />
                </div>
                <div style={{ padding: '2px 2px 0' }}>
                  <div className="tile-cap" style={{ color: 'var(--text)', fontSize: 11 }} title={asset.fileName}>
                    {asset.fileName}
                  </div>
                  {asset.caption && asset.caption !== asset.fileName ? (
                    <div className="tile-cap" style={{ marginTop: 2, fontSize: 10, lineHeight: 1.35 }}>
                      {asset.caption}
                    </div>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => void handleRemoveAsset(asset.id)}
                    disabled={assetBusy}
                    className="btn btn--ghost btn--small"
                    style={{ marginTop: 6, padding: '3px 8px', fontSize: 10, color: 'var(--bad)' }}
                  >
                    Remove
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="tiny" style={{ marginTop: 14 }}>
            No optional images added. The automatic artwork library will be used.
          </p>
        )}
      </section>

      {error && <ErrorNotice message={error} />}

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 20 }}>
        <button
          type="button"
          onClick={() => void handleRegenerate('preserve')}
          disabled={!!loading || assetBusy}
          className="btn btn--secondary"
          style={{ flex: '1 1 140px' }}
        >
          {loading === 'rewriting' ? '⏳' : '🔧'} Fix Grammar
        </button>
        <button
          type="button"
          onClick={() => void handleRegenerate('improve')}
          disabled={!!loading || assetBusy}
          className="btn btn--secondary"
          style={{ flex: '1 1 140px' }}
        >
          {loading === 'rewriting' ? '⏳' : '✨'} Improve
        </button>
        <button
          type="button"
          onClick={() => void handleApprove()}
          disabled={!canApprove}
          aria-busy={loading === 'approving'}
          className="btn btn--primary"
          style={{ flex: '2 1 240px' }}
        >
          {loading === 'approving' ? '⏳ Approving…' : '✅ Approve & Continue'}
        </button>
      </div>

      {!script.content.trim() && (
        <p style={{ color: 'var(--warn)', fontSize: 12, marginTop: 12 }}>
          Add some narration before approving the script.
        </p>
      )}
    </div>
  );
}
