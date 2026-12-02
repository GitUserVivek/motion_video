import type {
  ApiResponse,
  HealthStatus,
  ScriptResponse,
  JobResponse,
  JobAssetsResponse,
  VideoListItem,
  Settings,
  VideoConfig,
  ScriptAsset,
  ScriptAssetUpload,
  ScriptAssetOptions,
  ScriptAssetPick,
  JobAssetOptions,
  JobAssetPick,
  AssetChoiceCandidate,
  AssetSourcesResponse,
  JobResumeStage,
} from '@edumotion/shared';

const BASE = '/api';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...init?.headers },
    });
  } catch {
    throw new Error('Cannot reach the server. Check that the backend is running.');
  }

  const text = await res.text();
  let json: ApiResponse<T> | null = null;
  if (text) {
    try {
      json = JSON.parse(text) as ApiResponse<T>;
    } catch {
      // A proxy or crash can return HTML instead of the JSON envelope. Surface
      // the HTTP status instead of the misleading JSON parse error.
      throw new Error(
        res.ok
          ? 'The server returned an unexpected response.'
          : `Request failed (HTTP ${res.status}).`,
      );
    }
  }

  if (!res.ok || !json?.success) {
    throw new Error(json?.error?.message ?? `Request failed (HTTP ${res.status}).`);
  }

  return json.data as T;
}

export const api = {
  health: (): Promise<HealthStatus> => request('/health'),

  generateScript: (
    topic: string,
    duration?: number,
    language?: string,
  ): Promise<ScriptResponse> =>
    request('/scripts/generate', {
      method: 'POST',
      body: JSON.stringify({
        topic,
        config: { duration: duration ?? 40, ...(language ? { language } : {}) },
      }),
    }),

  validateScript: (
    content: string,
    mode: 'preserve' | 'improve',
    language?: string,
  ): Promise<ScriptResponse> =>
    request('/scripts/validate', {
      method: 'POST',
      body: JSON.stringify({ content, mode, config: language ? { language } : {} }),
    }),

  rewriteScript: (scriptId: string, mode: 'improve' | 'preserve'): Promise<ScriptResponse> =>
    request('/scripts/rewrite', {
      method: 'POST',
      body: JSON.stringify({ scriptId, mode }),
    }),

  approveScript: (scriptId: string, content: string): Promise<void> =>
    request('/scripts/approve', {
      method: 'POST',
      body: JSON.stringify({ scriptId, content }),
    }),

  listScriptAssets: async (scriptId: string): Promise<ScriptAsset[]> => {
    const data = await request<{ assets: ScriptAsset[] }>(`/scripts/${scriptId}/assets`);
    return data.assets;
  },

  uploadScriptAssets: async (
    scriptId: string,
    assets: ScriptAssetUpload[],
  ): Promise<ScriptAsset[]> => {
    const data = await request<{ assets: ScriptAsset[] }>(`/scripts/${scriptId}/assets`, {
      method: 'POST',
      body: JSON.stringify({ assets }),
    });
    return data.assets;
  },

  deleteScriptAsset: (scriptId: string, assetId: string): Promise<void> =>
    request(`/scripts/${scriptId}/assets/${assetId}`, { method: 'DELETE' }),

  /** Required artwork per scene, three candidates each, for Review Script. */
  getScriptAssetOptions: (scriptId: string): Promise<ScriptAssetOptions> =>
    request(`/scripts/${scriptId}/asset-options`),

  saveScriptAssetPicks: (
    scriptId: string,
    picks: ScriptAssetPick[],
  ): Promise<ScriptAssetPick[]> =>
    request(`/scripts/${scriptId}/asset-picks`, {
      method: 'PUT',
      body: JSON.stringify({ picks }),
    }).then((data) => (data as { picks: ScriptAssetPick[] }).picks),

  generateVideo: (scriptId: string, config: VideoConfig): Promise<JobResponse> =>
    request('/videos/generate', {
      method: 'POST',
      body: JSON.stringify({ scriptId, config }),
    }),

  getJob: (jobId: string): Promise<JobResponse> => request(`/jobs/${jobId}`),

  /** The artwork report changes at most once per job, so callers fetch it once. */
  getJobAssets: (jobId: string): Promise<JobAssetsResponse> =>
    request(`/jobs/${jobId}/assets`),

  searchArtwork: (query: string, providers?: string[]): Promise<AssetChoiceCandidate[]> =>
    request(`/assets/search?q=${encodeURIComponent(query)}${providers && providers.length ? `&providers=${encodeURIComponent(providers.join(','))}` : ''}`),

  uploadAsset: async (dataUrl: string, mimeType: string, name: string): Promise<AssetChoiceCandidate> =>
    request(`/assets/upload`, {
      method: 'POST',
      body: JSON.stringify({ dataUrl, mimeType, name }),
    }).then((data) => (data as { data: AssetChoiceCandidate }).data),

  /** Integrated sources and labelled manual-search links for a phrase. */
  getAssetSources: (query: string): Promise<AssetSourcesResponse> =>
    request(`/assets/sources?q=${encodeURIComponent(query)}`),

  getJobAssetOptions: (jobId: string): Promise<JobAssetOptions> =>
    request(`/jobs/${jobId}/asset-options`),

  saveJobAssetPicks: (jobId: string, picks: JobAssetPick[]): Promise<void> =>
    request(`/jobs/${jobId}/asset-picks`, {
      method: 'PUT',
      body: JSON.stringify({ picks }),
    }).then(() => undefined),

  listJobs: (): Promise<JobResponse[]> => request('/jobs'),

  cancelJob: (jobId: string): Promise<void> =>
    request(`/jobs/${jobId}/cancel`, { method: 'POST' }),

  /** `from` picks the pipeline stage to restart at; omit it to reuse whatever exists. */
  resumeJob: (jobId: string, from?: JobResumeStage): Promise<void> =>
    request(`/jobs/${jobId}/resume`, {
      method: 'POST',
      body: JSON.stringify(from ? { from } : {}),
    }),

  listVideos: (): Promise<VideoListItem[]> => request('/videos'),

  deleteVideo: (videoId: string): Promise<void> =>
    request(`/videos/${videoId}`, { method: 'DELETE' }),

  getSettings: (): Promise<Settings> => request('/settings'),

  updateSettings: (updates: Record<string, string>): Promise<void> =>
    request('/settings', { method: 'PATCH', body: JSON.stringify(updates) }),

  downloadUrl: (videoId: string): string => `${BASE}/videos/${videoId}/download`,
  streamUrl: (videoId: string): string => `${BASE}/videos/${videoId}/stream`,
  thumbnailUrl: (videoId: string): string => `${BASE}/videos/${videoId}/thumbnail`,
};
