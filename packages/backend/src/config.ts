import path from 'path';
import os from 'os';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Project root = packages/backend/../../.. = repo root
const ROOT_DIR = path.resolve(__dirname, '../../..');

// Models live one level above the project root: <parent>/models/<model_name>/
const MODELS_DIR = process.env['MODELS_DIR'] ?? path.resolve(ROOT_DIR, '..', 'models');

/** Chromium OpenGL backends Remotion accepts for `--gl`. */
export type RenderGl = 'angle' | 'egl' | 'swiftshader' | 'swangle' | 'vulkan' | 'angle-egl';

export const VALID_RENDER_GL: readonly RenderGl[] = [
  'angle',
  'egl',
  'swiftshader',
  'swangle',
  'vulkan',
  'angle-egl',
];

/**
 * RENDER_GL opts the renderer into a specific Chromium GL backend. Unset means
 * "let Chrome decide" (Remotion's default); the value is validated up front so
 * a typo fails loudly here instead of quietly rendering on the software path.
 */
function parseRenderGl(raw: string | undefined): RenderGl | null {
  const value = raw?.trim().toLowerCase();
  if (!value || value === 'null' || value === 'default' || value === 'none') return null;
  const match = VALID_RENDER_GL.find((candidate) => candidate === value);
  if (!match) {
    console.warn(
      `[Config] Ignoring RENDER_GL="${raw}": expected one of ${VALID_RENDER_GL.join(', ')}`,
    );
    return null;
  }
  return match;
}

export type AssetLicensePolicy = 'strict' | 'permissive';

/**
 * ASSET_LICENSE_POLICY decides what happens to an asset whose licence is not
 * identifiable, non-commercial or no-derivatives. Strict (the default) refuses
 * it; permissive is the explicit opt-out for a local classroom-only install.
 */
function parseLicensePolicy(raw: string | undefined): AssetLicensePolicy {
  const value = (raw ?? '').trim().toLowerCase();
  if (!value || value === 'strict') return 'strict';
  if (value === 'permissive') {
    console.warn(
      '[Config] ASSET_LICENSE_POLICY=permissive: assets with unverified licences may be used. ' +
        'Check them before publishing.',
    );
    return value;
  }
  console.warn(`[Config] Ignoring ASSET_LICENSE_POLICY="${raw}": expected strict or permissive`);
  return 'strict';
}

export type AssetVerifyMode = 'auto' | 'vision' | 'tags';

/**
 * ASSET_VERIFY controls artwork verification:
 *  - auto: deterministic rules, then the vision model for every accepted image;
 *  - vision: same as auto (the vision endpoint is the only model judge);
 *  - tags: deterministic rules only (no model call at all).
 *
 * The main script model is never used here: it writes scripts, it does not look
 * at pictures. The legacy value `llm` is accepted and means `vision`.
 */
export function parseAssetVerifyMode(raw: string | undefined): AssetVerifyMode {
  const value = (raw ?? '').trim().toLowerCase();
  if (!value) return 'auto';
  if (value === 'auto' || value === 'vision' || value === 'tags') return value;
  if (value === 'llm') {
    console.warn(
      '[Config] ASSET_VERIFY=llm now uses the vision model; artwork is no longer ' +
        'verified with the script model.',
    );
    return 'vision';
  }
  console.warn(
    `[Config] Ignoring ASSET_VERIFY="${raw}": expected auto, vision or tags`,
  );
  return 'auto';
}

export type GpuLayers = 'auto' | 'max' | number;

/**
 * LLM_GPU_LAYERS accepts "auto"/-1 (offload what fits), "max" (offload all
 * layers) or a concrete layer count. 0 disables the GPU entirely.
 */
function parseGpuLayers(raw: string | undefined): GpuLayers {
  const value = (raw ?? 'auto').trim().toLowerCase();
  if (value === '' || value === 'auto' || value === '-1') return 'auto';
  if (value === 'max') return 'max';
  const layers = parseInt(value, 10);
  return Number.isFinite(layers) && layers >= 0 ? layers : 'auto';
}

// The Ollama provider only needs a model name; its server lives on the standard
// local port unless VISION_API_URL says otherwise.
const VISION_PROVIDER = (process.env['VISION_PROVIDER'] ?? 'auto').trim().toLowerCase();

function visionApiUrl(): string {
  const configured = process.env['VISION_API_URL'];
  if (configured !== undefined && configured !== '') return configured;
  return VISION_PROVIDER === 'ollama' ? 'http://127.0.0.1:11434/v1' : '';
}

export const config = {
  port: parseInt(process.env['PORT'] ?? '3001', 10),
  nodeEnv: process.env['NODE_ENV'] ?? 'development',

  localLlm: {
    // Directory that contains model sub-folders: <MODELS_DIR>/<modelName>/<file>.gguf
    modelsDir: MODELS_DIR,
    // Sub-folder name inside modelsDir (also used as the HuggingFace repo slug default)
    modelName: process.env['LLM_MODEL_NAME'] ?? 'qwen3-8b-instruct-q4',
    // Explicit filename override; if omitted the downloader uses hfFile
    modelFile: process.env['LLM_MODEL_FILE'] ?? '',
    // HuggingFace repo to download from (owner/repo)
    hfRepo: process.env['LLM_HF_REPO'] ?? 'Qwen/Qwen3-8B-GGUF',
    // Which GGUF file inside that repo to fetch
    hfFile: process.env['LLM_HF_FILE'] ?? 'qwen3-8b-instruct-q4_k_m.gguf',
    // Context window size (tokens)
    contextSize: parseInt(process.env['LLM_CONTEXT_SIZE'] ?? '8192', 10),
    // GPU layers to offload ('auto'/max = offload what fits, 0 = CPU only)
    gpuLayers: parseGpuLayers(process.env['LLM_GPU_LAYERS']),
    // Compile llama.cpp with the local CUDA toolkit instead of downloading the
    // prebuilt binary. Needed when the prebuilt PTX is newer than the installed
    // NVIDIA driver (CUDA aborts with "unsupported toolchain"). Cached after
    // the first build.
    buildFromSource: /^(1|true|yes)$/i.test(
      process.env['LLM_BUILD_FROM_SOURCE'] ?? '',
    ),
    // Max tokens to generate per request
    maxTokens: parseInt(process.env['LLM_MAX_TOKENS'] ?? '2048', 10),
    // Generation timeout in ms
    timeoutMs: parseInt(process.env['LLM_TIMEOUT_MS'] ?? '180000', 10),
  },

  /**
   * Multi-stage storyboard generation (see plan.md). Every value is env-backed
   * so a constrained host can serialise the pipeline without a code change.
   */
  storyboard: {
    // 'legacy' keeps the single-call planner; 'multi-stage' runs the staged
    // pipeline. Flipped to 'multi-stage' once the staged path is complete.
    pipeline: process.env['STORYBOARD_PIPELINE'] === 'multi-stage'
      ? 'multi-stage' as const
      : 'legacy' as const,
    // Grammar-constrained JSON; 'prompt' falls back to asking for JSON in prose.
    structuredOutput: process.env['STORYBOARD_STRUCTURED_OUTPUT'] === 'prompt'
      ? 'prompt' as const
      : 'grammar' as const,
    // Attempts per stage, including the first one.
    stageAttempts: parseInt(process.env['STORYBOARD_STAGE_ATTEMPTS'] ?? '3', 10),
    // Per-stage generation budget; the model timeout is the default.
    stageTimeoutMs: parseInt(
      process.env['STORYBOARD_STAGE_TIMEOUT_MS'] ?? process.env['LLM_TIMEOUT_MS'] ?? '180000',
      10,
    ),
    // Targeted repairs: one invalid component / one invalid scene.
    componentRepairAttempts: parseInt(
      process.env['STORYBOARD_COMPONENT_REPAIR_ATTEMPTS'] ?? '2',
      10,
    ),
    sceneRepairAttempts: parseInt(process.env['STORYBOARD_SCENE_REPAIR_ATTEMPTS'] ?? '2', 10),
    // Scenes generated in parallel. 1 serialises the pipeline; the LLM service
    // already queues chats on its single context, so this is a scheduling knob.
    maxParallelScenes: Math.max(
      1,
      parseInt(process.env['STORYBOARD_MAX_PARALLEL_SCENES'] ?? '2', 10),
    ),
    // Shortest scene the allocator may produce, and the longest one it splits.
    minSceneFrames: Math.max(1, parseInt(process.env['STORYBOARD_SCENE_MIN_FRAMES'] ?? '24', 10)),
    maxSceneSeconds: Math.max(1, parseInt(process.env['STORYBOARD_SCENE_MAX_SECONDS'] ?? '8', 10)),
    temperatures: {
      understanding: parseFloat(process.env['STORYBOARD_TEMP_UNDERSTANDING'] ?? '0.2'),
      scenePlan: parseFloat(process.env['STORYBOARD_TEMP_SCENE_PLAN'] ?? '0.3'),
      visual: parseFloat(process.env['STORYBOARD_TEMP_VISUAL'] ?? '0.6'),
      components: parseFloat(process.env['STORYBOARD_TEMP_COMPONENTS'] ?? '0.1'),
      animation: parseFloat(process.env['STORYBOARD_TEMP_ANIMATION'] ?? '0.2'),
    },
    maxTokens: {
      understanding: parseInt(process.env['STORYBOARD_MAX_TOKENS_UNDERSTANDING'] ?? '1200', 10),
      scenePlan: parseInt(process.env['STORYBOARD_MAX_TOKENS_SCENE_PLAN'] ?? '1500', 10),
      visual: parseInt(process.env['STORYBOARD_MAX_TOKENS_VISUAL'] ?? '600', 10),
      components: parseInt(process.env['STORYBOARD_MAX_TOKENS_COMPONENTS'] ?? '1200', 10),
      animation: parseInt(process.env['STORYBOARD_MAX_TOKENS_ANIMATION'] ?? '700', 10),
    },
  },

  storage: {
    rootDir: ROOT_DIR,
    // Every job gets its own folder here: output/<jobId>/{video.mp4,audio.wav,…}.
    // See services/job.files.ts for the layout.
    outputDir: path.join(ROOT_DIR, 'output'),
    tempDir: path.join(ROOT_DIR, 'temp'),
    assetsDir: path.join(ROOT_DIR, 'assets'),
    // Optional artwork pack (SVG/PNG/JPG/WebP/GIF). Everything found here is
    // matched to a scene's concepts by file name and inlined into the props.
    resourcesDir: path.join(ROOT_DIR, 'resources'),
    dataDir: path.join(ROOT_DIR, 'data'),
    // Optional images uploaded against a draft script on Review Script.
    userAssetsDir: path.join(ROOT_DIR, 'data', 'user-assets'),
  },

  vision: {
    // Optional free/self-hosted image description. Use any OpenAI-compatible
    // vision endpoint (local Qwen2.5-VL, OpenRouter free model, Gemini free tier).
    // Unset means the deterministic filename/label metadata is used.
    provider: VISION_PROVIDER,
    apiUrl: visionApiUrl(),
    apiKey: process.env['VISION_API_KEY'] ?? '',
    model: process.env['VISION_MODEL'] ?? '',
    timeoutMs: Math.max(
      1000,
      parseInt(process.env['VISION_TIMEOUT_MS'] ?? '30000', 10) || 30000,
    ),
    // The backend owns the local server for the ollama provider: it starts
    // `ollama serve` when nothing listens and pulls the model once if missing.
    autostart: !/^(0|false|no|off)$/i.test(process.env['VISION_AUTOSTART'] ?? ''),
    // Absolute path is useful when ollama was installed outside this PATH
    // (containers, Kaggle, a per-user install).
    bin: process.env['VISION_OLLAMA_BIN'] || 'ollama',
    startTimeoutMs: Math.max(
      2000,
      parseInt(process.env['VISION_START_TIMEOUT_MS'] ?? '45000', 10) || 45000,
    ),
    pullTimeoutMs: Math.max(
      30000,
      parseInt(process.env['VISION_PULL_TIMEOUT_MS'] ?? '600000', 10) || 600000,
    ),
  },

  tts: {
    engine: (process.env['TTS_ENGINE'] ?? 'edge-tts') as 'kokoro' | 'edge-tts' | 'espeak',
    voice: process.env['TTS_VOICE'] ?? 'en-US-AriaNeural',
  },

  assets: {
    // Automatic discovery only ever *adds* files to the local artwork library.
    // A provider being down must never stop a video from rendering, so every
    // failure is logged and the built-in SVG glyphs take over.
    discoveryEnabled: !/^(0|false|no|off)$/i.test(process.env['ASSET_DISCOVERY'] ?? ''),
    // Colour-first, in order of preference: OpenMoji and Iconify return tinted
    // vector artwork (best for a 150px tile), Wikimedia and Openverse add real
    // photos and diagrams, the Met and Cleveland add CC0 museum images, and NASA
    // covers space and Earth science. A rate-limited provider is skipped
    // automatically. Iconify sits second because a diagram tile is illustrated
    // far better by an exact vector glyph than by a stock photograph whose file
    // name happens to share a word with the scene.
    providers: (process.env['ASSET_PROVIDERS'] ??
      'openmoji,clipart,iconify,wikimedia,openverse,met,cleveland,nasa,phylopic,pexels,unsplash,flaticon')
      .split(',')
      .map((provider) => provider.trim().toLowerCase())
      .filter((provider) => provider.length > 0),
    // BHL has no keyless API. Add `bhl` to ASSET_PROVIDERS and set a free key
    // from biodiversitylibrary.org/getapikey.aspx to enable it.
    bhlApiKey: (process.env['BHL_API_KEY'] ?? '').trim(),
    // Optional keyed sources. An empty key makes that provider a no-op, so a
    // keyless install never makes a request it cannot authenticate.
    pexelsApiKey: (process.env['PEXELS_API_KEY'] ?? '').trim(),
    unsplashAccessKey: (process.env['UNSPLASH_ACCESS_KEY'] ?? '').trim(),
    flaticonApiKey: (process.env['FLATICON_API_KEY'] ?? '').trim(),
    clipartApiKey: (process.env['CLIPART_API_KEY'] ?? '').trim(),
    // Strict = refuse unknown/non-commercial/no-derivative licences.
    licensePolicy: parseLicensePolicy(process.env['ASSET_LICENSE_POLICY']),
    // Search results are cached on disk; a repeated topic costs no requests.
    searchCacheTtlMs: Math.max(
      60 * 60 * 1000,
      (parseInt(process.env['ASSET_SEARCH_CACHE_TTL_HOURS'] ?? '168', 10) || 168) * 60 * 60 * 1000,
    ),
    // Downloaded artwork lands inside the existing artwork folder, so the same
    // matcher that indexes `resources/` picks it up with no extra wiring.
    autoAssetsDir: path.join(ROOT_DIR, 'resources', 'auto'),
    // Untouched downloads whose stored copy was sanitised or tinted. Kept under
    // data/ so the artwork library never indexes them as separate pictures.
    originalsDir: path.join(ROOT_DIR, 'data', 'assets', 'originals'),
    cacheDir: path.join(ROOT_DIR, 'data', 'assets'),
    manifestPath: path.join(ROOT_DIR, 'data', 'assets', 'manifest.json'),
    searchCachePath: path.join(ROOT_DIR, 'data', 'assets', 'search-cache.json'),
    creditsPath: path.join(ROOT_DIR, 'resources', 'auto', 'CREDITS.txt'),
    maxQueriesPerJob: Math.max(
      1,
      parseInt(process.env['ASSET_MAX_QUERIES'] ?? '18', 10) || 18,
    ),
    timeoutMs: Math.max(1000, parseInt(process.env['ASSET_TIMEOUT_MS'] ?? '8000', 10) || 8000),
    // A tile is small; anything bigger only bloats the inlined props JSON.
    maxSvgBytes: 400 * 1024,
    maxRasterBytes: 900 * 1024,
    verify: {
      mode: parseAssetVerifyMode(process.env['ASSET_VERIFY']),
      // Judgements are cached by a hash of the scene vocabulary + candidate, so
      // a repeated topic never pays for the same model call twice.
      cachePath: path.join(ROOT_DIR, 'data', 'assets', 'verify-cache.json'),
      // When a vision endpoint is configured (VISION_API_URL/VISION_MODEL) the
      // artwork itself — not just its file name — is checked against what the
      // scene needs. Disable to keep verification text-only.
      vision: !/^(0|false|no|off)$/i.test(process.env['ASSET_VERIFY_VISION'] ?? ''),
      // A rejection is not a dead end: the next-best candidate is offered to the
      // verifier before the tile falls back to its built-in glyph.
      maxCandidates: Math.max(
        1,
        parseInt(process.env['ASSET_MAX_CANDIDATES'] ?? '4', 10) || 4,
      ),
    },
  },

  research: {
    // 'wikipedia' uses the official keyless REST API. 'none' keeps every job
    // offline and marks claims unverified instead of inventing facts.
    provider: (process.env['RESEARCH_PROVIDER'] ?? 'wikipedia').trim().toLowerCase(),
    timeoutMs: Math.max(1000, parseInt(process.env['RESEARCH_TIMEOUT_MS'] ?? '7000', 10) || 7000),
    maxSources: Math.max(1, parseInt(process.env['RESEARCH_MAX_SOURCES'] ?? '3', 10) || 3),
    cacheDir: path.join(ROOT_DIR, 'data', 'research'),
  },

  render: {
    fps: parseInt(process.env['RENDER_FPS'] ?? '30', 10),
    // auto | cpu | gpu | dual-gpu. Auto picks based on detected hardware.
    profile: process.env['RENDER_PROFILE'] ?? 'auto',
    // Parallel frame renders. Remotion defaults to half the CPU cores, which
    // leaves most of a 4-vCPU box idle while a 40s video takes minutes.
    concurrency: Math.max(
      1,
      parseInt(
        process.env['RENDER_CONCURRENCY'] ?? String(Math.min(os.cpus().length, 8)),
        10,
      ) || 1,
    ),
    // Chromium's GL backend. 'angle'/'angle-egl' can use a real GPU; leaving it
    // unset lets Chrome pick (software SwiftShader on most headless boxes).
    gl: parseRenderGl(process.env['RENDER_GL']),
    maxConcurrentJobs: parseInt(process.env['MAX_CONCURRENT_JOBS'] ?? '1', 10),
    maxRetryCount: parseInt(process.env['MAX_RETRY_COUNT'] ?? '2', 10),
  },

  system: {
    totalRamGB: Math.round(os.totalmem() / 1024 / 1024 / 1024),
    cpuCount: os.cpus().length,
  },
} as const;

export type Config = typeof config;
