# Storyboard Generation → Multi-Stage AI Pipeline — Implementation Plan

Status: **plan only** (no source changes made yet).
Scope: `packages/backend` storyboard generation. The renderer contract, Remotion
components, TTS, subtitle timing, asset discovery and the API stay as they are.

---

## 1. Inspection findings (current state, as-is)

### 1.1 Where storyboard generation lives today

| Concern | File | Notes |
| --- | --- | --- |
| Orchestration + retries + scoring | `packages/backend/src/services/storyboard.service.ts` (910 lines) | `planStoryboard()` at `:132`; single `buildStoryboardPrompt()` call at `:144`; loop of 3 attempts at `:191`; repair via `repairStoryboard()` `:805` |
| The one giant prompt | `packages/backend/src/prompts/llm_prompts.ts:489` (`buildStoryboardPrompt`), system prompt `:467` | Measured on a 4-sentence / 30 s config: **13 132 characters ≈ 2 357 tokens** (plus a 333-character system prompt) for a script of ~250 characters. Scene rules, asset rules, pattern table, prop contracts, frame rules and a full JSON example all in one request |
| Content understanding | `services/content.analysis.ts:69` (`deriveContentAnalysis`, deterministic, no LLM) and `:144` (`contentAnalysisService.analyze`, LLM + research; instance at `:261`) | Two parallel notions of "analysis"; the worker calls the LLM one, `planStoryboard` falls back to the deterministic one |
| LLM client | `services/llm.service.ts` | `chat(messages, {temperature, top_p, num_predict})`; one model, one context, **serialized** through `chatQueue`; timeout `LLM_TIMEOUT_MS`; reasoning disabled via `noReasoningWrapper` |
| JSON extraction | `services/json.repair.ts:14` (`parseLooseJson`), `:87` (`repairJson`) | Tolerant extraction from fenced/prefixed text |
| Schema | `packages/shared/src/schemas/storyboard.schema.ts` | `ComponentNameSchema`, `SceneChildSchema`, `SceneInstructionSchema`, `StoryboardPlanSchema` (+ superRefine: contiguous frames, last scene ends at `totalFrames`) |
| Semantic validation | `services/storyboard.validation.ts:85` (`StoryboardValidator.validate`; class at `:80`) | Per-scene relevance, EndScreen/background rules, visual variety, narration alignment |
| Deterministic post-processing | `scene.director.ts:820` (`directStoryboard`), `:1130` (`enforceVisualVariety`); `storyboard.visuals.ts:1534` (`ensureSceneVisuals`), `:955` (`planSceneAssetSlots`); `storyboard.repair.ts:352`; `storyboard.screens.ts:513`; `scene.balance.ts:138`; `timing.service.ts:147`, `:114`; `subtitle.service.ts` (`snapSceneBoundaries`, `alignToScenes`) | Palettes, patterns, cameras, end screens, prop repair, caption injection, frame normalisation — all deterministic today |
| Asset pipeline | `storyboard.visuals.ts` + `asset.discovery.ts` (`buildStoryboardRequirements` `:169`, `compactQuery` `:776`, `isPartTerm` `:941`), `asset.engine/*` | Consumes `scene.keyTerms` / `scene.assetQueries` / `analysis.keyTerms[].visualCandidates` |
| Worker integration | `workers/render.worker.ts:212` (`planStoryboard`), steps `[4/8]`, `[4b]`, `[4c]`, `stopIfCancelled()` | Progress 30 → 33 → 34 |
| Renderer contract | `packages/renderer/src/compositions/EduVideo.tsx:39` (`COMPONENT_MAP`), `utils/sanitize.ts:134` (`sanitizeProps`, per-component cases `:136`–`:540`) | Last line of defence; coerces and drops unusable props |
| Artifacts | `services/job.files.ts:50` (`storyboard.json`), `:52` (`llm/storyboard.json`), `:72` (`timing-report.json`) | Written by `writeJobJson()` in the service |
| Tests | `src/__tests__/pipeline.integration.test.ts` (spies on `ollamaService.chat` at `:158`), `storyboard.repair/screens`, `timing`, `content`, `validation` … 30 files | No per-stage tests exist yet |

### 1.2 Dependency map (what calls what)

```
render.worker.ts:212
└── storyboardService.planStoryboard(jobId, script, config, durationMs, subtitles, contentAnalysis)
    ├── deriveContentAnalysis()            [fallback if no analysis]
    ├── buildStoryboardPrompt()            ← THE single giant call
    ├── ollamaService.chat(messages, {temperature, num_predict: 4096})   ×3 attempts
    ├── parseLooseJson() → normalizeRoot() → StoryboardPlanSchema.safeParse()
    │   └── repairStoryboard()  (component-name whitelist, contiguous frames)
    ├── prepareStoryboard()
    │   ├── ensureBackgroundRoots()        (BackgroundScene at root)
    │   ├── splitOversizedScenes()         (scene.balance, captions)
    │   ├── injectSubtitles()              (snapSceneBoundaries → alignToScenes → Subtitle children)
    │   ├── repairStoryboardProps()        (storyboard.repair)
    │   └── ensureSceneVisuals()           (artwork attach, uses analysis.keyTerms[].visualCandidates)
    ├── storyboardValidator.validate()     (StoryboardValidation)
    ├── directStoryboard() → repairSceneScreens() → repairStoryboardProps()
    │   → ensureEndScreenDuration() → normalizeStoryboardTiming()
    ├── storyboardValidator.validate()     (final)
    └── writeJobJson(llm/storyboard.json, storyboard.json, timing-report.json)
```

Downstream consumers that must keep working unchanged:
`render.service.ts` (Remotion CLI + props), `subtitle.service.ts` (SRT/JSON),
`asset.discovery.ts` + `asset.engine/*` (`scene.keyTerms`, `scene.assetQueries`,
`analysis.keyTerms[].visualCandidates`), `routes/jobs.ts` + UI (`storyboard.json`
preview), `RenderPage` asset report.

### 1.3 Why the current call fails (observed in code, not guessed)

- One request asks the model for content understanding, scene boundaries, visual
  design, component selection, props, asset queries, animation **and** exact
  frame arithmetic in a single 4 096-token JSON reply; truncation → invalid JSON
  → `repairStoryboard` → new attempt (3× the cost, same prompt).
- Frame arithmetic is delegated to the model (`min 60`, `max 240` frames, first
  scene at 0, last at `totalFrames`): a 5 s / 150-frame video cannot satisfy
  "4 scenes of ≥ 60 frames", so the schema is unsatisfiable by construction.
- `minScenes = 4` is hard-coded even for very short narration.
- Component names/props are free-form in the prompt while the real contract lives
  in the renderer (`sanitizeProps` + `COMPONENT_MAP`); the model can produce
  props that only the renderer knows are wrong — after a full round trip.
- Retries are whole-storyboard retries with a temperature jitter; a single bad
  scene discards every good scene.

---

## 2. Architecture assessment

### 2.1 Files to be modified (existing, additive first)

1. `packages/backend/src/services/llm.service.ts` — add structured-output
   support to `LlmChatOptions`: `grammar?`, `jsonSchema?`, `seed?`, `stop?`;
   pass `grammar` to `session.prompt()`; return timing/usage metadata
   (new optional `chatWithMeta()`; `chat()` keeps its signature).
2. `packages/backend/src/config.ts` — new `storyboard` config block (env-backed).
3. `packages/backend/src/services/storyboard.service.ts` — `planStoryboard()`
   becomes a thin delegate to the new orchestrator; keeps its signature and its
   `PlannedStoryboard` return type. All deterministic post-processing is moved
   out (Phase 7), not rewritten.
4. `packages/backend/src/workers/render.worker.ts` — only the storyboard step
   gets per-stage progress/cancellation; step labels and percentages stay
   compatible.
5. `packages/backend/src/services/job.files.ts` — add
   `llmStage(jobId, stage)` and `stageReport(jobId)`.
6. `packages/backend/src/prompts/llm_prompts.ts` — storyboard prompt moves to
   the new `storyboard/stages/*`; the old function is deleted in Phase 10.
7. `packages/shared/src/schemas/storyboard.schema.ts` — additive only:
   exported contract constants (`SCENE_PURPOSES`, `VISUAL_PATTERNS`, background/
   EndScreen rules) used by both backend and renderer.
8. `packages/renderer/src/utils/sanitize.ts` — consume those shared constants
   instead of its own duplicate lists (single source of truth). Defensive
   coercion stays exactly as-is.
9. `packages/backend/src/__tests__/*` — new stage/pipeline tests; the existing
   integration test fake is extended to answer per stage.

### 2.2 Files to be created

```
packages/backend/src/storyboard/
├── pipeline/
│   ├── orchestrator.ts        # stage sequencing, cancellation, progress
│   ├── assemble.ts            # deterministic final storyboard assembly
│   ├── frames.ts              # frame allocation + feasibility policy
│   ├── palette.ts             # palette/pattern/camera rotation (reuses constants)
│   ├── concurrency.ts         # bounded per-scene execution
│   └── retry.ts               # per-stage retry + failure classification
├── stages/
│   ├── stage.types.ts         # StageContext / StageResult / StageFailure
│   ├── stage.logger.ts        # [STAGE-n] logging + artifact writer
│   ├── content-understanding.{prompt,schema,stage}.ts
│   ├── scene-planning.{prompt,schema,stage}.ts
│   ├── visual-direction.{prompt,schema,stage}.ts
│   ├── component-generation.{prompt,schema,stage}.ts
│   └── animation-planning.{prompt,schema,stage}.ts
├── contracts/
│   ├── component-contracts.ts # registry: props, enums, ranges, defaults, rules
│   ├── asset-query.rules.ts   # query grammar + validation
│   └── schema-to-gbnf.ts      # Zod → GBNF/JSON-schema subset for the model
└── index.ts                   # public entry: planStoryboardMultiStage()

packages/backend/src/__tests__/
├── storyboard.stages.test.ts        # per-stage prompt/schema/validation
├── storyboard.frames.test.ts        # duration matrix, feasibility, continuity
├── storyboard.retry.test.ts         # JSON/truncation/timeout/component retries
├── storyboard.contracts.test.ts      # registry ↔ schema ↔ COMPONENT_MAP parity
├── storyboard.parallel.test.ts       # isolation, one-scene failure, ordering
└── storyboard.pipeline.test.ts       # full pipeline against mocked model

packages/backend/src/scripts/storyboard.smoke.ts   # real Qwen3-14B smoke test
```

### 2.3 Must remain unchanged (hard constraints)

- `StoryboardPlan`, `SceneInstruction`, `SceneChild`, `SubtitleEntry`,
  `StoryboardPlanSchema` **shape** — it is the Remotion render input.
- `planStoryboard(jobId, script, config, durationMs, subtitles, analysis)`
  signature and `PlannedStoryboard` return.
- `timingMode: 'scene-relative'` for child `startFrame`s.
- Caption injection: `Subtitle` children are produced by the backend, never by the
  model; narration in the final storyboard lives in those caption entries.
- `COMPONENT_MAP` and every component in `packages/renderer/src/components`.
- `sanitizeProps()` behaviour as the final safety net.
- Asset discovery / asset engine / approval flow; `scene.keyTerms` and
  `scene.assetQueries` remain the interface to it.
- `ContentAnalysis` type and `deriveContentAnalysis()` (kept as the deterministic
  fallback and as a validator of stage 1 output).
- Worker step names/percentages, `stopIfCancelled()` semantics, job status values.
- Artifact file names (`storyboard.json`, `llm/storyboard.json`,
  `timing-report.json`).

### 2.4 Backward-compatibility risks (and how the plan handles each)

| Risk | Mitigation |
| --- | --- |
| Frame continuity superRefine rejects any stage output | Frames are computed **only** in `pipeline/frames.ts`; the model never emits `startFrame`/`endFrame` |
| Scene ids change → asset report / UI keys break | Scene ids are generated deterministically (`scene-1…n` in narration order) and every stage addresses scenes by `sceneId` |
| Removing the "4-scene minimum" changes outputs | Guarded by the frame matrix tests (Phase 3) and golden fixtures (Phase 0) |
| Per-scene calls may be **slower** than one call on one T4 context | `llm.service.chat()` is serialized by `chatQueue`; parallelism is bounded and measured (Phase 8 gate), with `STORYBOARD_MAX_PARALLEL_SCENES=1` as the safe default |
| Renderer/renderer-registry drift while adding contracts | Parity test over `ComponentNameSchema` ∩ `COMPONENT_MAP` ∩ registry (Phase 5) |
| Legacy behaviour lost during rollout | `STORYBOARD_PIPELINE=multi-stage\|legacy` flag; legacy kept until Phase 10 acceptance |
| `ContentAnalysis` consumers silently break | Stage 1 emits a `ContentAnalysis`-compatible object plus an outline; both validated against narration |
| Two copies of "analysis" (LLM vs deterministic) diverge | Stage 1 replaces the ad-hoc `deriveContentAnalysis` call path; the deterministic function stays as fallback + fact checker |

---

## 3. Target design (what the phases build)

### 3.1 Stage contracts

| # | Stage | In | Out (schema name) | LLM? | Deterministic afterwards |
| --- | --- | --- | --- | --- | --- |
| 1 | Content understanding | narration, optional `ContentAnalysis`, language, metadata | `ContentOutline` (topic, domain, objective, concepts, entities, processes, comparisons, examples, facts, historical events, conclusion, ordered segments) | yes | facts cross-checked against narration |
| 2 | Scene planning | outline, narration, audio duration, fps, config | `ScenePlan` (per scene: `id`, `purpose` ∈ 9 values, `title`, narration segment indexes, key concepts, objective, weight) | yes | frames, min/max, scene-count bounds (`frames.ts`) |
| 3 | Visual direction | narration per scene, outline, scene plan, theme, language | `VisualDirection` per scene (`visualBrief`, `primaryVisual`, `supportingVisual`, `keyTerms`, `assetQueries[2–4 words]`, `visualRelationships`, `recommendedVisualPattern`, `suggestedPalette`, `backgroundPattern`, `visualComplexity`) | yes | query rules, dedupe, pattern support |
| 4 | Component generation | scene plan, visual direction, contract registry, theme, aspect ratio | `SceneComponents` per scene (`component`, `props`, `children[]`) | yes | contract validation, background/EndScreen rules, targeted repair |
| 5 | Animation planning | scene plan, components, audio/FPS, theme | `SceneAnimation` per scene (`animationIntent`, `revealOrder`, per child `startFrame`, `durationFrames`, `animation`) | yes | clamp to scene-relative bounds, monotonic reveal |
| — | Assembly | all stage outputs + subtitles | final `StoryboardPlan` (renderer contract) | no | palettes, patterns, cameras, captions, end screen, timing, validation |

Ordering: 1 → 2 sequential; 3 → 4 → 5 per scene with bounded concurrency;
assembly deterministic.

### 3.2 Non-negotiable design rules

- Each stage prompt states **one** responsibility, its exact input, its exact JSON
  schema; no copying of the old 2.5k-token prompt into every stage.
- Structured output is enforced by the engine (`LlamaJsonSchemaGrammar`), not by
  asking for JSON in prose; Zod validation runs on every stage output.
- All arithmetic (frames, durations, offsets) is TypeScript.
- Failures are isolated per scene and per stage; successful outputs are never
  regenerated.
- Every stage failure is logged with stage, scene id, attempt, category, schema
  issues, tokens, finish reason, duration.
- No new LLM instance, no second model, no unbounded concurrency.

---

## 4. Phases

Phase summary:

| Phase | Goal | Depends on | Size | Behaviour change |
| --- | --- | --- | --- | --- |
| 0 | Baseline, fixtures, flag | — | S | none |
| 1 | Structured-output + stage primitives | 0 | M | none |
| 2 | Stage 1 content understanding | 1 | M | behind flag |
| 3 | Stage 2 scene planning + frames | 2 | M | behind flag |
| 4 | Stage 3 visual direction | 3 | S | behind flag |
| 5 | Stage 4 components + contract registry | 4 | L | behind flag |
| 6 | Stage 5 animation planning | 5 | S | behind flag |
| 7 | Deterministic assembly | 6 | M | behind flag |
| 8 | Orchestration, parallelism, retries | 7 | M | flag default flips |
| 9 | Observability + artifacts | 8 | S | none |
| 10 | Tests, smoke test, cleanup | 9 | M | legacy removed |
| 11 | Acceptance + performance verification | 10 | S | none |

Each phase ends with: `npm run typecheck`, `npm test`, fixtures unchanged unless
the phase intentionally changes output (then the golden file is updated in the same
commit and called out).

### Phase 0 — Baseline, fixtures, feature flag

Tasks
- [ ] Capture 3 real jobs (10 s, 30 s, 60 s): `output/<job>/llm/storyboard.json`,
  `storyboard.json`, `timing-report.json` → `src/__tests__/fixtures/storyboard/`.
- [ ] Record current numbers per job: total storyboard-time, LLM calls, tokens,
  retries, failure mode (for the Phase 11 comparison).
- [ ] Add `STORYBOARD_PIPELINE` (`legacy` default) to `config.ts` + `.env.example`.
- [ ] Add a fixture loader used by later tests (script, config, subtitles,
  expected renderer-facing storyboard).

Exit criteria: fixtures committed; `npm test` green; no source behaviour changes.

### Phase 1 — Structured output and stage runtime primitives

Goal: make it possible for a stage to *reliably* return JSON before any stage exists.

Tasks
- [ ] `LlmChatOptions`: add `grammar?`, `jsonSchema?`, `seed?`, `stop?`;
  `chat()` keeps its contract. Add `chatWithMeta()` returning `{text, tokens,
  finishReason, durationMs}` for stage logging.
- [ ] `runChat()`: pass `{ grammar }` to `session.prompt()`; keep the existing
  empty/undecodable guards and CPU fallback untouched.
- [ ] `contracts/schema-to-gbnf.ts`: Zod → the JSON-schema subset
  `LlamaJsonSchemaGrammar` accepts (`type`, `properties`, `required`, `items`,
  `enum`, `const`, `anyOf`, `$defs`, `$ref`); unsupported keywords are stripped
  and logged. Unit-tested against all five stage schemas.
- [ ] Decision (record the outcome in the file header): use
  `zod-to-json-schema` **or** a hand-written converter for the subset above.
  Default: hand-written converter (no new runtime dependency), with the dependency
  as fallback if parity fails.
- [ ] `stages/stage.types.ts`: `StageContext`, `StageResult<T>`, `StageFailure`
  (`'invalid-json' | 'schema' | 'truncated' | 'timeout' | 'empty' | 'cancelled'`).
- [ ] `pipeline/retry.ts`: `runStage()` with max attempts (default 3), exponential
  backoff **only** for transient failures; deterministic validation failures go to
  the stage's own repair hook instead of a blind retry.
- [ ] `stages/stage.logger.ts`: `[STAGE-n]` start/done/failed lines matching the
  spec's log format, plus token/time capture.
- [ ] Config block (`STORYBOARD_*` env, see §5).

Exit criteria: unit test proves the grammar reaches `session.prompt`; retry
classifier tests (invalid JSON vs timeout vs schema); no storyboard behaviour
change yet.

### Phase 2 — Stage 1: content understanding

Tasks
- [ ] `content-understanding.schema.ts`: `ContentOutlineSchema`, narratively
  ordered segments, `fact` entries with `kind`/`value`.
- [ ] `content-understanding.prompt.ts`: single responsibility, narration as the
  only fact source, language preserved, "do not invent" rules, exact schema.
- [ ] `content-understanding.stage.ts`: input assembly (narration, optional
  `ContentAnalysis`, language, metadata), grammar-constrained call, Zod validation,
  fact check (every number/date in the outline must appear in the narration;
  failures are dropped, not retried).
- [ ] Map the outline to the existing `ContentAnalysis` (additive superset:
  `topic`, `domain`, `learningObjectives`, `keyTerms[].visualCandidates`,
  `claims[]`, `subtopics`) so every downstream consumer keeps working.
- [ ] Keep `deriveContentAnalysis()` as deterministic fallback **and** as the
  cross-check when the stage fails.
- [ ] Wire into the worker's existing `contentAnalysisService.analyze()` step so
  only one analysis is produced per job (no duplicate LLM analysis).

Exit criteria: all three fixtures produce a schema-valid outline on attempt 1;
outline→`ContentAnalysis` passes `ContentAnalysisSchema`; no invented numbers in
any fixture; existing `content.test.ts` still passes.

### Phase 3 — Stage 2: scene planning + deterministic frames

Tasks
- [ ] `scene-planning.schema.ts`: scenes with `id`, `purpose` (hook, define,
  process, compare, example, data, explain, recap, ending), `title`, ordered
  narration segment indexes, key concepts, narrative objective, weight.
  **No `startFrame`/`endFrame`.**
- [ ] `scene-planning.prompt.ts`: boundary rules from the spec (new concept, new
  process step, comparison direction change, temporal transition, example,
  conclusion), no equal-duration splitting, no fixed minimum, scene count adapts
  to content and duration.
- [ ] `scene-planning.stage.ts`: call, validation (segment coverage: every
  narration segment belongs to exactly one scene, order preserved, ids unique),
  scene-level repair (`STORYBOARD_SCENE_REPAIR_ATTEMPTS=2`) that regenerates only
  the offending scene boundary.
- [ ] `pipeline/frames.ts`:
  - input: scenes + weights + `totalFrames` + `fps`;
  - output: contiguous `startFrame`/`endFrame`, first = 0, last = `totalFrames`,
    no gaps/overlaps;
  - duration proportional to narration weight (character count of the scene's
    segments);
  - feasible bounds computed from `totalFrames` (`minSceneFrames` = clamp of
    `STORYBOARD_SCENE_MIN_FRAMES`, `maxSceneFrames` = `maxSeconds × fps`, only if
    both fit);
  - explicit policy when constraints are infeasible (shrink minimums, merge
    adjacent scenes, or reduce scene count) — logged, never silently invalid.
- [ ] Remove the hard-coded `minScenes = 4` from the new path.

Exit criteria: the duration matrix from the spec passes (1 s, 5 s, 10 s, 30 s,
60 s, long, uneven, single-scene) with contiguity asserted; impossible input
yields an adjusted plan plus a logged policy choice; narration segment coverage
is 100 %.

### Phase 4 — Stage 3: visual direction

Tasks
- [x] `visual-direction.schema.ts`: per-scene fields listed in §3.1 with bounded
  array lengths (2–3 key terms, 1–3 queries).
- [x] `visual-direction.prompt.ts`: English queries, 2–4 meaningful words, must
  name a visible subject with domain context, diagram words preferred; the
  `ProcessFlow`/`SplitScreenComparison`/`Timeline`/`AnnotatedCallout`/
  `ConceptDiagram`/`AnimatedNumber`/`QuestionCard`/`SummaryScene` selection rules
  from the spec; no invented objects.
- [x] `visual-direction.stage.ts`: per-scene execution, bounded concurrency.
- [x] `contracts/asset-query.rules.ts`: validation reusing existing helpers
  (`compactQuery`, `isPartTerm`, stopword/fragment checks); reject narration
  fragments and abstract terms; dedupe across scenes; prefer analysis
  `visualCandidates` when the model's query is empty.
- [x] Keep `scene.keyTerms` / `scene.assetQueries` as the output field names so
  `asset.discovery.ts` and `ensureSceneVisuals()` need no change.

Exit criteria: every fixture scene has ≥ 1 valid distinct query; the spec's
negative examples are rejected by unit tests; no duplicate queries across scenes.

### Phase 5 — Stage 4: component generation + contract registry

Tasks
- [x] `contracts/component-contracts.ts`: one entry per `ComponentName` with
  required/optional props, enums, numeric ranges, defaults, max children,
  allowed children, background/EndScreen rules, subtitle prohibition.
- [x] Parity test: registry ≡ `ComponentNameSchema` ≡ renderer `COMPONENT_MAP`;
  fails the build if a component is added on one side only.
- [x] `component-generation.prompt.ts`: registry excerpt (not free text) + visual
  direction + theme + aspect ratio; rules: only registered components, exact prop
  contracts, never invent properties, keep the root `BackgroundScene`, final scene
  `EndScreen`, never emit `Subtitle` children, no redundant visuals.
- [x] `component-generation.stage.ts`: per-scene call, contract validation,
  targeted repair of only the invalid component (`STORYBOARD_COMPONENT_REPAIR_
  ATTEMPTS=2`) with the contract + validation error in the repair prompt.
- [x] Emit the shared contract constants from
  `packages/shared/src/schemas/storyboard.schema.ts` and make
  `packages/renderer/src/utils/sanitize.ts` read them (no duplicate lists).
  Behaviour of `sanitizeProps()` must not change — verified by its existing usage
  and by the renderer fixture test.

Implementation notes
- The root shell is chosen in TypeScript (`rootComponentFor(isLastScene)`), not by
  the model: `EndScreen` on the final scene, `BackgroundScene` everywhere else. A
  reply that proposes the other root is corrected with a logged note instead of
  a retry.
- The root's `theme` always comes from the video config, so two scenes of one
  job cannot disagree about it.
- Optional props are filled with their contract default during coercion, so the
  stored storyboard does not depend on the renderer's fallbacks.
- `mapWithConcurrency` moved to `pipeline/concurrency.ts` (stage 3 and stage 4
  both use it) instead of being duplicated per stage.

Exit criteria: parity test green; all fixture scenes validate against the
registry; previously-retried storyboards now pass on attempt 1 (measured in
Phase 11).

### Phase 6 — Stage 5: animation planning

Tasks
- [ ] `animation-planning.schema.ts`: per scene `animationIntent`, `revealOrder`
  (child indexes), per child `startFrame` (scene-relative), `durationFrames`,
  `animation`.
- [ ] `animation-planning.prompt.ts`: reveal order, narration synchronisation,
  only animations the renderer supports, no overlap unless the contract allows,
  no scene-boundary changes.
- [ ] `pipeline/animation.normalize.ts`: clamp `startFrame ≥ 2`, `startFrame +
  duration < sceneDuration`, monotonic reveal order, drop unsupported animation
  names; reuse `timing.service` conventions where they already exist.

Exit criteria: every scene satisfies the child-frame rules **before**
`normalizeStoryboardTiming()` runs; clamping unit tests; no changes to scene
boundaries.

### Phase 7 — Deterministic assembly

Tasks
- [ ] `pipeline/assemble.ts`: stage outputs → final `StoryboardPlan`, reusing the
  existing deterministic modules in their current order: `ensureBackgroundRoots`
  → `splitOversizedScenes` → `injectSubtitles` (snap + align) →
  `repairStoryboardProps` → `ensureSceneVisuals` → `directStoryboard` →
  `repairSceneScreens` → `repairStoryboardProps` → `ensureEndScreenDuration` →
  `normalizeStoryboardTiming` → `storyboardValidator.validate`.
- [ ] `pipeline/palette.ts`: palette rotation `sky, violet, coral, teal,
  sunshine, rose, mint, indigo` with "no identical consecutive" and the existing
  `PATTERN_CYCLE` / `CAMERA_CYCLE` (reuse `scene.director.ts` constants; do not
  fork them).
- [ ] `directStoryboard()` keeps its signature; the orchestrator calls it exactly
  as `storyboard.service.ts` does today.
- [ ] Write `storyboard.json`, `llm/storyboard.json`, `timing-report.json` from
  the same place as today (`writeJobJson`).

Exit criteria: for the fixtures, the assembled storyboard is deep-equal to the
legacy output (allowing only the intentional scene-count/frame differences, which
are enumerated in the fixture diff); a fixture render through Remotion still
succeeds.

### Phase 8 — Orchestration, parallelism, retries, cancellation

Tasks
- [ ] `pipeline/orchestrator.ts`: sequence stages 1 → 2, then per-scene 3 → 4 →
  5; assemble; validate; return `PlannedStoryboard`.
- [ ] `pipeline/concurrency.ts`: `mapWithConcurrency(items, limit, fn)` with a
  configurable limit (`STORYBOARD_MAX_PARALLEL_SCENES`, default 2) and a
  fully-serialized mode (=1) for constrained hosts.
- [ ] Results keyed by `sceneId`; order restored from the scene plan before
  assembly; one scene's failure cannot corrupt others.
- [ ] Retry policy per stage (defaults: 3 attempts, component repair 2, scene
  repair 2); exponential backoff for transient failures only; no retry for schema
  failures that already went through the targeted repair.
- [ ] `stopIfCancelled()` checks between stages and inside the per-scene map;
  cancelled jobs stop the pipeline without writing a half storyboard.
- [ ] Progress: `planning_storyboard` (30 %) → stages report sub-progress through
  the existing `updateJob`/scene-progress hooks without changing step names.
- [ ] Measurement gate: compare wall-clock of `MAX_PARALLEL_SCENES=1` vs `2` on a
  60 s fixture. If the serialized `chatQueue` provides no gain, keep 1 as the
  default and document it (do not add extra contexts until Phase 11 shows VRAM
  headroom).
- [ ] Flip `STORYBOARD_PIPELINE` default to `multi-stage`; keep `legacy` for one
  release.

Exit criteria: `storyboard.parallel.test.ts` (success order, one-scene failure,
cancellation) passes; `storyboard.pipeline.test.ts` runs the full pipeline with
mocked per-stage payloads; both flag values work.

### Phase 9 — Observability and artifacts

Tasks
- [ ] Stage log lines per spec §10: start, done (with duration/tokens), failure,
  repair, validation, assembly.
- [ ] `job.files.ts`: `llm/stages/<stage>.json` per stage and
  `llm/stage-report.json` (stage, attempt, duration, prompt/completion tokens,
  finish reason, retries, scene count, validation result).
- [ ] Never log secrets; keep prompts in the artifact files only when the existing
  `llm/storyboard.json` already stores them (same policy).

Exit criteria: report contains per-stage times/tokens/retry counts for all five
stages; log format matches the spec sample.

### Phase 10 — Tests, smoke test, migration, cleanup

Tasks
- [ ] Stage tests (valid outline, missing concepts, invalid scene plan, boundary
  preservation, invalid visual direction, invalid component props, invalid
  animation config).
- [ ] Frame tests, retry tests, integration tests (all from the spec §12 list),
  with mocked per-stage LLM responses (extend the existing `vi.spyOn(
  ollamaService, 'chat')` fake to route on the stage system prompt).
- [ ] `scripts/storyboard.smoke.ts`: real Qwen3-14B run on a 30 s narration;
  asserts final schema, timing continuity, scene count, per-stage latency and
  token use; instruction documented in the README.
- [ ] Delete `buildStoryboardPrompt()` and `STORYBOARD_SYSTEM_PROMPT` only after
  no caller/test imports them; migrate `storyboard.service.ts` and the integration
  test in the same commit.
- [ ] Remove the legacy path and the `STORYBOARD_PIPELINE` flag.
- [ ] Update `plan.md`/README with the final architecture summary and structure.

Exit criteria: `npm run typecheck` + `npm test` green in all workspaces; smoke
test passes; no reference to the old prompt remains.

### Phase 11 — Acceptance and performance verification

Tasks
- [ ] Walk the spec §15 checklist and record evidence per item.
- [ ] Measure per-stage latency/tokens and total storyboard time vs the Phase 0
  baseline (same three jobs); do not claim a speedup without these numbers.
- [ ] Check VRAM/RAM with one model + one context under the chosen concurrency;
  record the headroom before considering extra contexts.
- [ ] Tune temperatures/token budgets from measurements, not guesses.
- [ ] Produce the deliverables list from spec §14 (structure, files, prompts,
  schemas, retry/parallel design, tests, env vars, migration notes, performance).

Exit criteria: every acceptance criterion demonstrably met; results recorded in
`plan.md` (results section) or the final report.

---

## 5. Configuration and environment variables (new)

| Variable | Default | Purpose |
| --- | --- | --- |
| `STORYBOARD_PIPELINE` | `multi-stage` (Phase 8+) | `legacy` for one release |
| `STORYBOARD_STAGE_ATTEMPTS` | `3` | Max attempts per stage |
| `STORYBOARD_STAGE_TIMEOUT_MS` | `LLM_TIMEOUT_MS` | Per-stage budget |
| `STORYBOARD_COMPONENT_REPAIR_ATTEMPTS` | `2` | Targeted component repair |
| `STORYBOARD_SCENE_REPAIR_ATTEMPTS` | `2` | Targeted scene repair |
| `STORYBOARD_MAX_PARALLEL_SCENES` | `2` (measured; `1` = serialized) | Per-scene concurrency |
| `STORYBOARD_SCENE_MIN_FRAMES` | `24` | Feasible lower bound (not a hard 60) |
| `STORYBOARD_SCENE_MAX_SECONDS` | `8` | Upper bound per scene |
| `STORYBOARD_STRUCTURED_OUTPUT` | `grammar` | `grammar` or `prompt` (fallback) |
| `STORYBOARD_TEMP_UNDERSTANDING` | `0.2` | Stage 1 |
| `STORYBOARD_TEMP_SCENE_PLAN` | `0.3` | Stage 2 |
| `STORYBOARD_TEMP_VISUAL` | `0.6` | Stage 3 |
| `STORYBOARD_TEMP_COMPONENTS` | `0.1` | Stage 4 |
| `STORYBOARD_TEMP_ANIMATION` | `0.2` | Stage 5 |
| `STORYBOARD_MAX_TOKENS_*` | 1200 / 1500 / 600 / 1200 / 700 | Per-stage caps |

Unchanged: `LLM_MODEL_NAME=Qwen3-14B-GGUF`, `LLM_HF_REPO=Qwen/Qwen3-14B-GGUF`,
`LLM_HF_FILE=Qwen3-14B-Q4_K_M.gguf`, `LLM_CONTEXT_SIZE`, `LLM_GPU_LAYERS`.
Model swap is out of scope unless the smoke test proves the current model cannot
satisfy a stage.

---

## 6. Testing strategy

- Mocked, deterministic: per-stage fake responses routed by stage, so no test needs
  a GPU. Existing seam (`vi.spyOn(ollamaService, 'chat')`) is extended, not
  replaced.
- Real-model smoke test (`scripts/storyboard.smoke.ts`): one 30 s narration,
  asserts schema + continuity + timing, prints per-stage latency/tokens.
- Frame matrix: 1 s, 5 s, 10 s, 30 s, 60 s, long, uneven, single scene.
- Failure matrix: invalid JSON, JSON in prose, truncated output, timeout, empty
  reply, one invalid component, one invalid scene, cancellation mid-pipeline.
- Compatibility: fixture storyboard renders through Remotion; `sanitizeProps`
  behaviour unchanged; `ContentAnalysis` consumers unchanged.

---

## 7. Out of scope (explicitly)

- New renderer components or visual redesign.
- TTS, subtitle extraction, timing service rewrite (reused as-is).
- Asset search providers, licences, approval UI.
- Frontend changes other than none.
- Changing the model or quantisation.
- Any change to `output/<job>/` layout beyond the new `llm/stages/` files.

---

## 8. Acceptance checklist mapped to phases

| Spec requirement | Phase |
| --- | --- |
| No single giant storyboard call | 2–8 |
| Every stage has an explicit input/output contract | 1–7 |
| Scene planning precedes visual generation | 3 → 4 |
| Bounded, configurable parallelism | 8 |
| Independent per-stage retries | 1, 8 |
| Successful outputs survive later failures | 8 |
| Props validated against real renderer contracts | 5 |
| Deterministic frame calculation | 3 |
| Impossible timing handled explicitly | 3 |
| Final JSON compatible with the renderer | 7, 10 |
| Existing video generation keeps working | 0, 7, 10 |
| Automated tests pass | every phase, final gate 10 |
| Real Qwen3-14B generation succeeds | 10, 11 |

---

## 9. Progress log

| Phase | Commit | State |
| --- | --- | --- |
| — | `scripts: install edge-tts when no TTS engine is present` | done (start.sh, run.sh) |
| 0 | this commit | done: fixtures, measured legacy baseline, `STORYBOARD_PIPELINE` flag |
| 1 | `storyboard: add grammar-constrained output and the stage runtime` | done: `chatWithMeta`, `zodToGbnfSchema`, `runStage`, stage logging |
| 2 | `storyboard: add stage 1, content understanding` | done: outline schema/prompt/stage, `ContentAnalysis` mapping, fact check |
| 3 | `storyboard: add stage 2 scene planning and deterministic frames` | done: scene schema/prompt/stage, coverage repair, `pipeline/frames.ts` |
| 4 | `storyboard: add stage 3, visual direction` | done: visual direction schema/prompt/stage, asset query rules, stage tests |
| 5 | `storyboard: add stage 4 component generation and the contract registry` | done: component contracts + parity test, stage 4 prompt/stage with targeted repair, shared contract constants |
