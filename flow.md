# Editorial Video Pipeline — Complete Workflow

Last updated: 30 November 2026.
This document describes what actually runs today, in the order it runs.

---

## 1. System map

| Piece | Where | Responsibility |
|---|---|---|
| Frontend | `packages/frontend` (React + Vite, port 5173) | Create script, configure video, approve, confirm artwork, watch render, view history |
| Backend API | `packages/backend` (Express, port 3001) | Script generation, jobs, artwork library, settings, static `/output` browser |
| Render worker | `packages/backend/src/workers/render.worker.ts` | Polls the job queue and runs the whole video pipeline in-process |
| Renderer | `packages/renderer` (Remotion) | Scene components, built-in SVG glyphs, frame rendering |
| Shared | `packages/shared` (zod schemas + types) | API contracts used by frontend and backend |
| Local LLM | `llama.cpp` GGUF (default `qwen3-8b-instruct-q4`) | Script generation/rewrite, content analysis, storyboard planning |
| Vision judge | Ollama (`config.assets.verify.vision`) | Rejects artwork that does not depict the tile's subject |
| TTS | `edge-tts` (preferred) or `espeak-ng` | Narration MP3/WAV + measured word timings |
| Video | Remotion (headless Chrome) + ffmpeg | Frames, MP4, thumbnails, black/frozen/quality inspection |
| Storage | `data/` JSON document store, `output/<jobId>/`, `resources/`, `assets/` | Jobs, scripts, videos, artwork, per-job artifacts |

The backend starts the render worker on boot. Only one job renders at a time.

---

## 2. End-to-end flow

```mermaid
flowchart TD
    A[Dashboard] --> B[Create video: topic or pasted script]
    B --> C[LLM writes script]
    C --> D[Review Script: validate, fix grammar, upload own images]
    D -->|Approve script| E[Job queued: pending]
    E --> F[Worker picks job: processing]
    F --> G[1. Narration audio + TTS timings]
    G --> H[2. Subtitle cues + validation]
    H --> I[3. Content analysis + claims/research]
    I --> J[4. Storyboard planning + scene director]
    J --> K[5. User images attached]
    K --> L[6. Artwork discovery + vision verification + automatic attach]
    L --> M[Freeze storyboard and publish artwork slots]
    M --> N{User confirms every slot?}
    N -->|Not yet| W[Job waits up to 30 min]
    W --> N
    N -->|Yes| O[Apply picks, copy artwork into job folder]
    N -->|Timeout| O2[Keep automatic matches]
    O --> P[Semantic + layout validation]
    O2 --> P
    P -->|Blocking issues| X[Job failed]
    P -->|Pass| Q[Render scenes with Remotion]
    Q --> R[MP4 + thumbnail, quality + editorial inspection]
    R -->|Blocking quality issues| X
    R -->|Pass| S[Save video record, job completed]
    S --> T[Render page plays video, History lists it]
```

---

## 3. Stage 1 — Script

Page: `/create` → `/script`.

1. User enters a topic (or pastes a script) and a target duration/language.
2. `POST /api/scripts/generate` asks the local LLM for a narration script.
   Missing or malformed JSON is repaired; the raw response is kept.
3. `POST /api/scripts/validate` reports factual/grammar issues without changing text.
4. `POST /api/scripts/rewrite` offers **Fix Grammar** and a rewrite pass.
   The script is never silently replaced: the user sees and approves the text.
5. Optional images: `POST /api/scripts/:scriptId/assets` (PNG/JPEG/WebP, compressed
   client-side, max count/size enforced). Each upload may have a caption and
   keywords; `DELETE /api/scripts/:scriptId/assets/:assetId` removes one.
6. `POST /api/scripts/approve` creates the project/job and queues it.

There is deliberately **no artwork picker on this page**. Before a storyboard
exists, the pipeline cannot know which pictures the scenes will need, so any
choice here would be a guess.

---

## 4. Stage 2 — Video configuration

Page: `/configure`.

Choices: duration, aspect ratio (9:16, 16:9, 1:1), animation theme, language and voice.
A voice that does not belong to the selected language is replaced automatically.
These become the job's `config_json`; an unset voice falls back to the language default.

---

## 5. Stage 3 — Job pipeline

Status: `pending` → `processing`. One worker cycle takes the oldest pending job.

| # | Progress | `current_step` | What happens | Written to the job folder |
|---|---|---|---|---|
| 1 | 5% | `generating_audio` | Full narration synthesized; TTS word timings captured when available | `audio.wav` |
| 2 | 20% | `aligning_subtitles` | Cues timed against the narration (`measured` engine word timings or `estimated` fallback timings), split/merged to short readable cues, timing rules checked | `subtitles.srt`, `subtitles.json` |
| 3 | 22% | `analyzing_content` | Domain, key terms, claims, misconception checks; research is best-effort | `content-analysis.json`, `research.json` |
| 4 | 30% | `planning_storyboard` | LLM plans scenes from the narration; scene director assigns components; scenes split to length limits; props repaired to renderer-safe shapes | `llm/storyboard.json` |
| 5 | 33% | `analyzing_user_assets` | Uploaded images matched to scenes whose caption/keywords they explain | (in memory) |
| 6 | 34% | `discovering_scene_assets` | Scene-specific search queries (anchored on the video's own subject), downloads into `resources/auto/`, library matching, vision verification, automatic attachment | audit in memory |
| 7 | 38% | `awaiting_asset_approval` | Storyboard frozen; one confirmation slot per artwork tile published; **job pauses** | `asset-approval.json`, `assets.json` |
| 8 | 38% | `applying_asset_choices` | Confirmed choices applied, artwork copied into the job | `assets/accepted/`, `assets/rejected/`, updated `assets.json` |
| 9 | 39% | `validating_storyboard` | Content, caption-boundary and layout validation; warnings logged, blocking issues fail the job | `validation-report.json`, `subtitle-report.json` |
| 10 | 40–95% | `rendering` | Scenes persisted, then Remotion renders the MP4; per-scene counters update | `frames/`, `render-metrics.json` |
| 11 | 88% | `validating` | ffmpeg checks (progress intentionally drops back to 88% for the report) (duration, size, audio, black/frozen segments) + editorial checks (overlaps, truncation, duplicate text, unverified artwork) | `quality-report.json` |
| 12 | 96% | `saving` | Thumbnail + `videos` record | `video.mp4`, `thumbnail.jpg` |
| 13 | 100% | `completed` | Job done; the render page plays the video | — |

### Storyboard repair (before anything renders)

Deterministic fixes applied to every plan:

- legacy `SplitScreenComparison` titles → `left`/`right`;
- string `ProcessFlow` steps and `Timeline` events → objects;
- `ObjectGroup` string items (`["cube","pyramid"]`) → `{type,label}` objects, and
  layout aliases (`horizontal`→`row`, `vertical`→`grid`); geometry names map to
  real glyphs (`faces`→cube, `edges`→edge, `vertices`→vertex, `box`→cube,
  `tent`→pyramid). Without this, scenes rendered blank;
- `EducationalObject` type normalisation;
- unsafe/mixed chemical equations dropped;
- Marathi label wording fixed;
- scenes without a visual brief get one derived from their caption.

### Artwork discovery

- Search terms come from each scene's tiles and captions, anchored to the
  video's subject (`cube faces`, not human faces).
- Downloads are bounded and cached; library files under `resources/` and
  `assets/` are also indexed (id, tokens, dimensions).
- Every candidate is verified by the vision judge when enabled; a rejected
  candidate is skipped and the rejection reason is recorded.
- User-uploaded images are never replaced by automatic matches or pins.

---

## 6. Stage 4 — Artwork confirmation (the gate)

Page: `/render`, while the job status is `awaiting_assets`.

This is the first point where the real tiles exist, so every picture is decided
here and nothing renders on an automatic guess.

For each scene the page shows the caption and every artwork slot with:

- the caption word/phrase and the tile label;
- "Illustrates … in …" (why this scene needs it);
- up to **3 library/downloaded candidates** with thumbnails and an `auto` marker;
- a **built-in icon** tile drawn with the renderer's own SVG glyph;
- a **search box** per tile (`GET /api/assets/search?q=…`) to look up any other
  file in the local artwork library and use one of the results.

Rules:

- Every slot is pre-selected with its automatic match (or the built-in glyph);
  the confirm button stays disabled until all slots have a choice.
- `PUT /api/jobs/:jobId/asset-picks` requires exactly one entry per slot:
  - unknown slot → `400 UNKNOWN_ASSET_SLOT`
  - duplicate slot → `400 DUPLICATE_ASSET_SLOT`
  - file not in the library index → `400 INVALID_ASSET`
  - a slot left out → `400 INCOMPLETE_ASSET_CHOICES`
- Confirming applies the files to the frozen storyboard, sets the job back to
  `processing`, and the worker resumes at validation.
- A `null` choice keeps the built-in glyph and removes any automatic file from
  that tile.
- Waiting is capped at **30 minutes**; after that the job renders the automatic
  matches so a forgotten tab cannot stall the queue.
- The job can be cancelled while waiting (`POST /api/jobs/:jobId/cancel`).
- The artwork used is filed per job:
  - `assets/accepted/` — copies of the files the video uses;
  - `assets/rejected/` — copies of candidates the verifier refused, with the
    reason in `assets.json`.

The worker holds the render slot while waiting (one video at a time), so later
jobs start after this one is confirmed, cancelled or timed out.

---

## 7. Stage 5 — Render and quality

1. Storyboard scenes are persisted to the `scenes` table and the job's
   `assets_json` is refreshed for the render page.
2. Remotion renders every scene; scene counters and progress update live.
3. ffmpeg quality checks: expected duration/width/height/fps, audio track,
   black segments, frozen segments.
4. Editorial checks: duplicate title/bubble/caption text, component overlaps,
   diagram spread and label length, title truncation, empty panels, artwork
   without alt text, instructor bounds, caption sentence fragments.
5. Any failure/blocking issue marks the job `failed` with the reasons and the
   report path. A passed job saves the video record and becomes `completed`.

---

## 8. Job states

| Status | Meaning |
|---|---|
| `pending` | Queued; worker picks the oldest first |
| `processing` | Any pipeline step is running |
| `awaiting_assets` | Paused at the artwork confirmation gate |
| `completed` | Video saved; `videoId` available |
| `failed` | Terminal error (validation/quality/exception after retries) |
| `cancelled` | Cancelled by the user |

Transitions:

- approve → `pending`
- worker pickup → `processing`
- after discovery → `awaiting_assets`
- confirm / 30-minute timeout → `processing`
- finish → `completed`
- exception → retry as `pending` up to `MAX_RETRY_COUNT` (default 2, so 3 attempts total), then `failed`
- validation/quality blocking issues → `failed` immediately (a re-render would repeat)
- `POST /api/jobs/:jobId/cancel` → `cancelled` (allowed from `pending`, `processing`, `awaiting_assets`)
- `POST /api/jobs/:jobId/resume` from `failed`/`cancelled` → `pending`, retry count and `assets_json` reset
- backend restart → jobs left in `processing` or `awaiting_assets` are re-queued as `pending`; they restart from narration (a fresh run rebuilds the storyboard and asks for artwork confirmation again)

---

## 9. Job folder layout

Everything one video produced lives in `output/<jobId>/`:

```
video.mp4                 final H.264 video
thumbnail.jpg
audio.wav                 narration that was muxed in
subtitles.srt / .json     final cues
storyboard.json           directed storyboard (components + props)
llm/storyboard.json       raw model attempts
content-analysis.json     domain, key terms, claims
research.json             sources, when research ran
validation-report.json    semantic/structural findings
subtitle-report.json      caption source and per-scene cues
timing-report.json        relative/absolute frame audit
quality-report.json       ffmpeg + editorial report, sampled frames
render-metrics.json       render profile/timing/size
frames/                   sampled frames used for visual review
assets.json               selections, accepted/rejected files, queries
asset-approval.json       published slots + confirmed picks
visual-requirements.json  per-scene concept, asset forms, queries, style profile
attribution.json          licence/provenance record for every external file used
CREDITS.txt               human-readable credits, shipped with the video
assets/accepted/          copies of every artwork file the video uses
assets/rejected/          copies of refused candidates (with reasons)
user-assets.json          uploads and whether each was used
```

`/output/` is served by the backend as a browsable static tree, so a job folder
can be inspected or downloaded whole.

---

## 10. API surface

### Health / settings
| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | Service + dependency status |
| GET | `/api/settings` | Current settings |

### Scripts
| Method | Path | Purpose |
|---|---|---|
| POST | `/api/scripts/generate` | Write a script from a topic |
| POST | `/api/scripts/validate` | Check text, no rewrite |
| POST | `/api/scripts/rewrite` | Grammar/rewrite pass |
| POST | `/api/scripts/approve` | Approve text and create the job |
| GET, POST | `/api/scripts/:scriptId/assets` | List / upload user images |
| DELETE | `/api/scripts/:scriptId/assets/:assetId` | Remove one upload |
| GET | `/api/scripts/assets/:assetId/preview` | Thumbnail of an upload |

### Jobs
| Method | Path | Purpose |
|---|---|---|
| GET | `/api/jobs` | Recent jobs |
| GET | `/api/jobs/:jobId` | Poll status/progress |
| GET | `/api/jobs/:jobId/assets` | Artwork each tile actually uses |
| GET | `/api/jobs/:jobId/asset-options` | Published artwork slots (404 until the job reaches the gate) |
| PUT | `/api/jobs/:jobId/asset-picks` | Confirm every slot |
| POST | `/api/jobs/:jobId/cancel` | Cancel |
| POST | `/api/jobs/:jobId/resume` | Requeue a failed/cancelled job |

### Artwork
| Method | Path | Purpose |
|---|---|---|
| GET | `/api/assets/search?q=` | Search the library, fetching live provider results for the query |
| GET | `/api/assets/sources?q=` | Integrated source status, licence policy and manual search links |
| GET | `/api/assets/<path>` | Read-only image preview (path-traversal safe) |

### Videos
| Method | Path | Purpose |
|---|---|---|
| POST | `/api/videos/generate` | Create/re-queue a video job |
| GET | `/api/videos` | Video library |
| GET | `/api/videos/:videoId/stream` | Inline playback |
| GET | `/api/videos/:videoId/download` | Download MP4 |
| GET | `/api/videos/:videoId/thumbnail` | Poster |
| DELETE | `/api/videos/:videoId` | Delete a video |

Legacy endpoints `GET /api/scripts/:scriptId/asset-options` and
`PUT /api/scripts/:scriptId/asset-picks` still exist, but the review page no
longer offers them. Any pins saved earlier are applied during discovery and can
still be overridden at the confirmation gate.

---

## 11. Artwork sources and precedence

1. **User upload** — highest priority; never replaced.
2. **Confirmed choice** at the artwork gate — replaces the automatic match.
3. **Automatic verified match** — downloaded (`auto/…`) or local library.
4. **Built-in glyph** — drawn by the renderer when no file is chosen.

### Providers

Tried in `ASSET_PROVIDERS` order; the first fully confident match ends the
search. Every source is optional, and a failing one is skipped.

| Provider | Key | What it adds |
|---|---|---|
| `openmoji`, `iconify` | keyless | Colour vector glyphs for a tile |
| `wikimedia` | keyless | Diagrams, photos, historical plates |
| `openverse` | keyless | CC-licensed photos from many archives |
| `met`, `cleveland` | keyless | CC0 museum artwork |
| `nasa` | keyless | Space and Earth-science imagery |
| `phylopic` | keyless | Species silhouettes (SVG, CC0/CC BY) |
| `bhl` | `BHL_API_KEY` | Illustration plates from public-domain books |
| `pexels` | `PEXELS_API_KEY` | Stock photography (official API; credit the photographer) |
| `unsplash` | `UNSPLASH_ACCESS_KEY` | Stock photography (official API; demo 50 req/h) |
| `flaticon` | `FLATICON_API_KEY` | Vector icons (documented v3 API; attribution required on free plan) |

Each provider is an independent adapter under `services/asset.engine/providers/`
with the same contract: search, licence, source metadata. Downloads stay in one
central downloader so no adapter can bypass the byte limit, SVG sanitiser,
licence gate or path checks. A keyless install simply makes no request to a
keyed source.

Sources without a public API are **not** scraped. Storyset, unDraw, DrawKit,
ManyPixels, Icons8 Ouch, Blush, SVG Repo, Open Peeps, Humaaans, LottieFiles,
Lordicon, Rive and Mixkit are exposed as labelled search links
(`GET /api/assets/sources?q=…`, and the “Browse other sources” panel on the
artwork confirmation board). LottieFiles states that it has no public API for
free animation search; SVG Repo has no API and blocks automated access. PhyloPic
vector files are pure black, so downloaded silhouettes are tinted before they
are stored.

### Visual requirements, style, ranking and licensing

After storyboard planning, each scene is turned into a structured requirement
(`visual-requirements.json`): concept, preferred asset forms
(scientific diagram / illustration / photograph / historical photograph / map /
animation / icon), several search queries derived from the scene's own words,
and preferred formats. The rules look for visual-form language ("labelled",
"cycle", "map", "animation"), never for a topic name.

One **style profile** is fixed per video from the animation theme and the
content analysis (modern flat illustration, playful, minimal line,
photorealistic, historical archive). Flat-illustration videos do not mix in
stock photos unless the analysis explicitly asks for photographic material, so
the video keeps a consistent visual language.

Candidates are ranked with explanations before anything is downloaded:
semantic relevance, style fit, source/scientific accuracy, measured resolution,
transparency, format compatibility, licence suitability and duplicates. Scientific
and historical scenes weight the accuracy of the source above looks — a labelled
Wikimedia plate outranks a prettier stock photo. Ranking decisions and refused
candidates are logged, and the licence assessment of every stored file is kept
in the asset manifest (`assets.json`).

Licences are classified before download. `ASSET_LICENSE_POLICY=strict` (default)
refuses licences that are unknown, non-commercial (NC) or no-derivatives (ND);
`permissive` is the explicit opt-out for an unpublished classroom install. Every
job writes `attribution.json` and `CREDITS.txt` with title, source page, provider,
creator, licence, licence URL, commercial/modification permission, attribution
requirement, download timestamp and original filename. The original download is
kept under `data/assets/originals/` whenever sanitising or tinting changed the
stored copy.

Downloads are inspected by their bytes, not their extension: format sniffing,
dimensions/aspect ratio, alpha detection and SVG structure. A Lottie validation
helper checks animation JSON (embedded assets only, no external image URLs), but
no provider currently downloads animations. A 404 HTML page is rejected instead
of being rendered as a picture. Resizing, background removal and format conversion are **not**
implemented — the project has no pixel pipeline, so the original is preserved
and the limitation is reported by `/api/assets/sources` rather than approximated.

`SceneAssetUse.source` records which one was used (`user`, `downloaded`,
`library`, `builtin`), and the render page shows the file (or the glyph) per
scene.

---

## 12. Running, building, rebuilding

Prerequisites: Node 20+, ffmpeg, a Chrome/Chromium for Remotion, `edge-tts`
(or `espeak-ng`), a local GGUF model, optionally Ollama for the vision judge.

```bash
# one-time
npm install
cp .env.example .env        # if present; configure model/TTS paths

# development
npm run dev:backend         # http://localhost:3001
npm run dev:frontend        # http://localhost:5173

# production-ish
./start.sh                  # rebuilds shared/renderer/backend, starts both
./stop.sh
```

Build order matters: `shared` → `renderer` → `backend` → `frontend`
(`npm run build` does all four).

The backend logs the running commit and build time and warns when `dist/` is
older than the latest commit. **A stale backend is the usual cause of a new page
calling an endpoint that returns Express's `Cannot GET …` page** — rebuild and
restart before debugging the route itself.

Useful checks:

```bash
npm test -w packages/backend        # backend tests (includes the asset-engine suites)
npm test -w packages/frontend       # UI tests
npm run build -w packages/backend
```

---

## 13. Guarantees and known limits

- No topic hard-coding: visuals come from the narration, the scene director and
  matched artwork, not from a per-topic template list.
- Captions are never cut mid-word; a cue may continue a sentence across a scene
  boundary, but a scene does not start with a stray fragment.
- Facts in diagrams/tiles are checked (equations, measurements, claims) and
  unsafe ones are dropped rather than rendered.
- Artwork is verified by the vision judge when available; file-name matching is
  the fallback and is recorded as such.
- Every render needs one explicit artwork confirmation per tile (or a 30-minute
  timeout). There is no "pick nothing and hope" path.
- One job renders at a time; while a job waits at the artwork gate the worker is
  occupied and later jobs stay queued.
- A backend restart during a paused render discards that run's progress: the job
  restarts from narration and asks for confirmation again.
- The confirmation search fetches from the live providers for that query, caches
  the result on disk for a week, and merges it with the local library. An offline
  box returns local files only, and the built-in glyph remains the fallback.
- Asset reuse is content-addressed: the same bytes are downloaded once and shared
  by every later video; search results are cached with a configurable TTL.
- An asset selection cannot be regenerated after the storyboard is frozen without
  cancelling and re-queuing the job; the confirmation board offers replacement,
  manual search and the built-in glyph instead. A confirmed pick is effectively
  locked, because nothing replaces it after confirmation.
- Animation sources are manual links. The renderer has no Lottie/Rive player, so
  downloaded animation files are validated but not embedded in compositions;
  built-in Remotion animations remain the automatic motion fallback.
- Asset folders are written for jobs started after this flow existed; older job
  folders are not backfilled.
