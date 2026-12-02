// Script modes
export type ScriptMode = 'topic' | 'own-script';
export type ScriptStatus = 'draft' | 'approved' | 'rejected';
export type JobStatus =
  | 'pending'
  | 'processing'
  | 'awaiting_assets'
  | 'completed'
  | 'failed'
  | 'cancelled';
export type AspectRatio = '9:16' | '16:9' | '1:1';
export type AnimationTheme = 'modern' | 'playful' | 'minimal' | 'educational';
export type TtsEngine = 'kokoro' | 'edge-tts' | 'espeak';

// Re-export from schemas to avoid duplication
export type {
  ComponentName,
  SubtitleEntry,
  StoryboardPlan,
  SceneChild,
  SceneInstruction,
} from '../schemas/storyboard.schema.js';

export type {
  ContentAnalysis,
  ContentClaim,
  ContentClaimKind,
  ContentClaimStatus,
  ContentKeyTerm,
  ResearchSource,
} from '../schemas/content.schema.js';

export interface Project {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface Script {
  id: string;
  projectId: string;
  mode: ScriptMode;
  content: string;
  status: ScriptStatus;
  createdAt: string;
}

export interface VideoConfig {
  duration: 40 | 60 | 90 | number;
  aspectRatio: AspectRatio;
  language: string;
  voice: string;
  animationTheme: AnimationTheme;
  subtitles: boolean;
  backgroundMusic: boolean;
  fps: number;
  width: number;
  height: number;
}

export interface Job {
  id: string;
  projectId: string;
  status: JobStatus;
  progress: number;
  currentStep: string;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  retryCount: number;
}

export interface Video {
  id: string;
  jobId: string;
  filePath: string;
  downloadUrl: string;
  durationSeconds: number;
  sizeBytes: number;
  thumbnailPath: string | null;
  createdAt: string;
}

export interface Settings {
  llmModelName: string;
  llmModelsDir: string;
  ttsEngine: TtsEngine;
  ttsVoice: string;
  outputDir: string;
  maxConcurrentJobs: number;
  defaultDuration: number;
  defaultAspectRatio: AspectRatio;
}

// API request/response types
export interface GenerateScriptRequest {
  topic: string;
  config: Partial<VideoConfig>;
}

export interface OwnScriptRequest {
  content: string;
  mode: 'preserve' | 'improve';
  config: Partial<VideoConfig>;
}

export interface ScriptResponse {
  scriptId: string;
  content: string;
  wordCount: number;
  estimatedDurationSeconds: number;
}

export interface GenerateVideoRequest {
  scriptId: string;
  config: VideoConfig;
}

/** One image attached to a script before approval. */
export interface ScriptAsset {
  id: string;
  scriptId: string;
  fileName: string;
  mimeType: string;
  caption: string | null;
  keywords: string[];
  /** Same-origin URL for the Review Script thumbnail. */
  previewUrl: string;
  createdAt: string;
}

/** Optional user upload sent from Review Script. */
export interface ScriptAssetUpload {
  name: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  dataUrl: string;
  label?: string;
  width?: number;
  height?: number;
}

/** One artwork candidate the user can pick for a required scene asset. */
export interface AssetChoiceCandidate {
  /** Library-relative file, e.g. `auto/leaf-1a2b3c4d.svg`. */
  id: string;
  /** Same-origin URL that renders the file in the picker. */
  previewUrl: string;
  source: 'downloaded' | 'library';
  /** Provider or licence note shown under the thumbnail. */
  note?: string;
  /** Source/provider name, when the file was downloaded automatically. */
  provider?: string;
  /** Human-readable licence name. */
  license?: string;
  licenseUrl?: string;
  author?: string;
  /** Page the asset was published on, for attribution. */
  sourceUrl?: string;
  attributionRequired?: boolean;
}

/** One thing a scene needs a picture of, mapped to the words it illustrates. */
export interface AssetChoiceSlot {
  /** Stable key the pick is stored under. */
  key: string;
  /** The caption word/phrase this artwork illustrates. */
  word: string;
  /** Short label shown on the diagram tile. */
  label: string;
  icon: string;
  /** Why the scene needs this picture, quoting the caption. */
  why: string;
  candidates: AssetChoiceCandidate[];
  /** What the automatic matcher chose; null means the built-in glyph. */
  autoAssetId?: string | null;
  /** Where the picture sits in the frozen storyboard. */
  target?: { childIndex: number; kind: AssetTargetKind; index?: number; side?: string };
}

export type AssetTargetKind = 'item' | 'step' | 'event' | 'side' | 'single';

/** One confirmed artwork choice for a planned scene slot. */
export interface JobAssetPick {
  key: string;
  /** Library file, or null to keep the built-in glyph. */
  assetId: string | null;
}

/** Artwork slots of a job paused before rendering, with the saved picks. */
export interface JobAssetOptions {
  scenes: ScriptSceneAssets[];
  picks: JobAssetPick[];
  confirmed: boolean;
}

/** Required artwork for one planned scene of the script. */
export interface ScriptSceneAssets {
  sceneId: string;
  caption: string;
  slots: AssetChoiceSlot[];
}

/** Artwork the user picked for one required slot. */
export interface ScriptAssetPick {
  key: string;
  label: string;
  icon: string;
  word?: string;
  assetId: string;
}

export interface ScriptAssetOptions {
  scenes: ScriptSceneAssets[];
  picks: ScriptAssetPick[];
}

/** One source in the asset-source directory. */
export interface AssetSourceInfo {
  id: string;
  label?: string;
  name?: string;
  category: string;
  requiresCredentials?: boolean;
  credentialEnv?: string;
  docsUrl?: string;
  note: string;
  enabled?: boolean;
  configured?: boolean;
}

/** A labelled search link for a source with no public API. */
export interface AssetSourceLink {
  id: string;
  name: string;
  site: string;
  category: string;
  license: string;
  licenseUrl?: string;
  note: string;
  browseOnly: boolean;
  searchUrl: string;
}

/** Source availability and licence policy, plus manual search fallbacks. */
export interface AssetSourcesResponse {
  query: string;
  licensePolicy: 'strict' | 'permissive';
  processing: Record<string, boolean>;
  integrated: AssetSourceInfo[];
  manual: AssetSourceLink[];
}


/** One diagram tile of one scene and the artwork it ended up with. */
export interface SceneAssetUsage {
  sceneIndex: number;
  label: string;
  icon: string;
  /** Library-relative file, e.g. `auto/heart-1a2b3c4d.svg`; null = built-in glyph. */
  asset: string | null;
  source: 'downloaded' | 'library' | 'builtin' | 'user';
  /** Same-origin URL that renders the file, so the UI can show a preview. */
  previewUrl?: string;
  /** Candidates the verifier rejected for this slot, with the reason. */
  rejected?: Array<{ asset: string; reason: string }>;
}

export interface JobAssetsResponse {
  /** Artwork each scene picked, with a preview URL per file. */
  assets: SceneAssetUsage[];
}

export interface JobResponse {
  jobId: string;
  status: JobStatus;
  progress: number;
  currentStep: string;
  error: string | null;
  videoId?: string;
  /** Scenes rendered so far — only meaningful while `currentStep` is `rendering`. */
  scenesCompleted?: number;
  scenesTotal?: number;
  /**
   * True once the artwork report exists. The report itself is fetched once from
   * `/api/jobs/:id/assets`, so the 2-second job poll stays small.
   */
  assetsAvailable?: boolean;
}

export interface VideoListItem {
  id: string;
  jobId: string;
  title: string;
  durationSeconds: number;
  sizeBytes: number;
  createdAt: string;
  downloadUrl: string;
  thumbnailUrl: string | null;
}

export interface ApiError {
  code: string;
  message: string;
  details?: unknown;
}

export interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: ApiError;
}

export interface HealthStatus {
  status: 'ok' | 'degraded' | 'down';
  services: {
    database: boolean;
    llm: boolean;
    tts: boolean;
    ffmpeg: boolean;
    renderer: boolean;
    /** @deprecated use llm */
    ollama?: boolean;
  };
  version: string;
  uptime: number;
}
