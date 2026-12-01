import { languageName, normalizeLanguage, type ContentAnalysis, type VideoConfig } from '@edumotion/shared';
import { formatContentAnalysisForStoryboard } from './content-analysis.prompt.js';

/**
 * Storyboard instructions.
 *
 * Key improvements over the previous version:
 * - Scene boundaries are driven by narrative meaning (steps, comparisons, topic
 *   changes) not by an arbitrary equal-division rule.
 * - Each scene specifies a "purpose" and a "visualBrief" that describes what is
 *   actually happening in the narration — not a generic icon or placeholder.
 * - Visual pattern selection (ProcessFlow, ComparisonChart, Timeline, etc.) is
 *   tied to what the narration is doing at that moment.
 * - Explicit rules prevent repeated identical layouts across consecutive scenes.
 * - Child animation timings are scene-relative (starting at 0), not absolute,
 *   so the backend can inject them without offset arithmetic.
 * - No default "three-card keyword layout". The model must justify every visual
 *   against the narration text.
 */
export function buildStoryboardPrompt(
  script: string,
  config: VideoConfig,
  audioDurationMs: number,
  analysis?: ContentAnalysis,
): string {
  const totalFrames = Math.ceil((audioDurationMs / 1000) * config.fps);
  const targetDurationSec = audioDurationMs / 1000;

  // Scene count: derived from the narration's natural segments, not from time alone.
  // We allow 4–8 scenes; the model decides how many the content actually needs.
  const minScenes = 4;
  const maxScenes = Math.min(8, Math.max(minScenes, Math.ceil(targetDurationSec / 6)));

  const analysisBlock = analysis
    ? formatContentAnalysisForStoryboard(analysis)
    : 'No structured analysis available. Derive the domain and key terms from the narration.';

  const availableComponents = [
    'AnimatedText', 'AnimatedNumber', 'Character', 'Teacher',
    'EducationalObject', 'ObjectGroup', 'ConceptDiagram',
    'MultiplicationTable', 'ImageScene', 'BackgroundScene',
    'Subtitle', 'QuestionCard', 'Confetti', 'EndScreen', 'ProgressBar',
    'SplitScreenComparison', 'ProcessFlow', 'Timeline', 'HighlightedRegion',
    'AnimatedDiagram', 'NumberCounter', 'KineticTypography', 'ObjectZoom', 'Callout',
    'SpeechBubble', 'AnnotatedCallout', 'ComparisonChart', 'SummaryScene',
  ];

  const targetLang = languageName(config.language);
  const isDevanagari = normalizeLanguage(config.language) === 'mr';

  return `You are a professional educational video storyboard planner. Your job is to convert the narration below into a JSON storyboard where every visual directly explains the words being spoken at that moment.

SCRIPT (the ONLY content this video may contain):
${script}

CONTENT ANALYSIS (derived from this narration — use it to understand what to show):
${analysisBlock}

VIDEO SPECS:
- Total frames: ${totalFrames}  |  Duration: ${targetDurationSec.toFixed(1)}s  |  FPS: ${config.fps}
- Aspect ratio: ${config.aspectRatio}  |  Theme: ${config.animationTheme}
- Target scenes: ${minScenes}–${maxScenes} (choose based on how many distinct ideas the narration contains)
- On-screen text language: ${targetLang}${isDevanagari ? ' (Devanagari script — use the same words as the narration)' : ''}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
SCENE BOUNDARY RULES (read carefully)
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Create a new scene when the narration does ONE of these:
  1. Introduces a new concept, term, or entity.
  2. Begins a new step in a process or sequence.
  3. Switches from one side of a comparison to the other.
  4. Marks a clear temporal shift (then, next, after that, finally).
  5. Delivers the main conclusion or takeaway.

Do NOT create a new scene just because:
  - You have shown one fact.
  - Equal time has passed.
  - You want to display the next keyword.

A short hook + a long explanation + a brief summary is a valid 3-scene video.
A 7-step process narration might need 7 scenes — that is also valid.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
REQUIRED FIELDS PER SCENE
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Every scene must include:
  "purpose"      — one of: hook | define | process | compare | example | data | explain | recap | ending
  "visualBrief"  — a specific description of what is on screen: name the objects, arrows, values or
                   relationships. NOT "a nice visual" or "an illustration of the topic".
                   Bad:  "a visual showing the concept of profit"
                   Good: "a shop receipt with COST = ₹80, SELLING PRICE = ₹100, PROFIT = ₹20 highlighted in green"
  "keyTerms"     — 1–3 CONCRETE NOUNS copied verbatim from the narration (the things a picture
                   could show: "cube", "face", "vertex", "receipt"). Never verbs, filler or
                   sentence fragments ("ever wondered", "built", "together", "count them").
  "assetQueries" — 1–3 English image-search phrases, each 2–4 words: the visible subject plus
                   what disambiguates it. See ASSET SEARCH RULES below.
  "animationIntent" — what moves or is revealed and in what order
  "transition"   — cut | fade | slide | wipe

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
ASSET SEARCH RULES (assetQueries)
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
assetQueries are sent to image libraries (OpenMoji, Iconify, Wikimedia, Openverse).
They are NOT sentences, titles or narration, and they must name something a camera
or illustrator could show.

DO:
  - Name the visible object and disambiguate it with the video's own subject.
    Geometry video about a cube: "cube face", "cube edge", "cube vertex" — never
    bare "face" (human faces) or bare "edge" (platform edges).
  - Prefer diagram words for concepts: "water cycle diagram", "cube labelled diagram",
    "triangle area diagram", "food chain diagram".
  - Keep the words the narration actually uses for the object.

DO NOT:
  - Copy narration fragments or verbs: "ever wondered", "shapes built", "count them",
    "come together", "simple parts", "step by step", "for example". These return random
    stock photos and are rejected downstream.
  - Search for the scene title, the lesson's moral, or an abstraction ("understanding",
    "importance", "concept").
  - Repeat the same query in scene after scene.

Examples for a "how 3D shapes are built" lesson:
  face scene  → ["cube face diagram", "cube flat surface"]
  edge scene  → ["cube edge labelled", "tetrahedron edges"]
  vertex scene→ ["cube vertices labelled", "pyramid apex vertex"]
  cube example→ ["labelled cube faces edges vertices"]

TILE LABELS: labels inside ConceptDiagram / ProcessFlow / AnnotatedCallout name the
object or concept ("Face", "Edge", "Vertex", "6 faces"). Never a sentence fragment
("Ever Wondered", "Shapes Built", "Come Together"), never a verb phrase, never the
image's description text.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
VISUAL PATTERN SELECTION
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Choose the child components based on what the narration is doing:

  Narration describes a PROCESS or SEQUENCE
    → ProcessFlow with the actual step labels from the narration
    → Or AnimatedDiagram with an equation or flow

  Narration COMPARES two things
    → SplitScreenComparison with the actual items on each side
    → Or ComparisonChart with real values from the narration

  Narration gives a DEFINITION or INTRODUCES a concept
    → AnnotatedCallout pointing at an object or diagram
    → Or ConceptDiagram with the concept and its parts
    → Or AnimatedDiagram

  Narration contains a TIMELINE or HISTORICAL SEQUENCE
    → Timeline with the actual events and dates from the narration

  Narration contains MEASURED VALUES or STATISTICS
    → AnimatedNumber or NumberCounter with the real value
    → Never invent a number that is not in the narration

  Narration asks a QUESTION or creates curiosity
    → QuestionCard with the actual question text
    → Or SpeechBubble

  Narration CONCLUDES or RECAPS
    → SummaryScene listing only the points the narration actually made
    → Final scene MUST use EndScreen

  Narration INTRODUCES a character or speaker
    → Teacher (at most 3 scenes total; never in the ending scene)

  HOOK or OPENING
    → Bold AnimatedText headline + one strong visual (not Teacher)

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
VISUAL VARIETY RULES
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
- No two consecutive scenes may use the same palette.
- No two consecutive scenes may have identical child component sets.
- No scene may use AnimatedText as its ONLY content (except the hook, which may pair it with one visual).
- Rotate through these palettes: sky, violet, coral, teal, sunshine, rose, mint, indigo
  Assign them in order; skip a palette only if the previous scene used it.
- Rotate background patterns: grid, dots, waves, none — cycle in this order.
- Use at least 3 distinct primary visual components across all scenes.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
WHAT NOT TO DO
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
- Do NOT put a calculator, plant, cloud, server, lightbulb or any object unless the narration names it.
- Do NOT use AnimatedText to repeat the narration verbatim — write a SHORT title (3–8 words) that names the idea.
- Do NOT add Subtitle children — the backend injects captions from measured audio timings.
- Do NOT invent statistics, percentages, dates or scientific claims not in the narration.
- Do NOT use "three keyword cards" as a layout. If you have three keywords, explain them with a diagram or a process flow.
- Do NOT set every scene to the same palette, the same pattern, or the same layout.
- Do NOT overcrowd: one primary visual + one short title is enough. Add a second visual only if the narration requires it.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
FRAME TIMING
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
- Scene startFrame and endFrame are ABSOLUTE video frames.
- Scene frames must be CONTIGUOUS: first scene starts at 0, last ends at ${totalFrames}.
- Distribute frames proportionally to the amount of narration in each scene.
- Do not make the first scene very short and dump the rest into the final scene.
- Max scene duration: 240 frames (8 seconds). Split longer scenes.
- Min scene duration: 60 frames (2 seconds).
- Every child "startFrame" is RELATIVE to its own scene (scene-local, starts at 0).
- A child must start at ≥ 2 frames into its scene.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
COMPONENT PROP CONTRACTS
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
SplitScreenComparison: { "left": {"content":"...","label":"..."}, "right": {"content":"...","label":"..."}, "comparisonLabel":"vs" }
AnnotatedCallout:      { "subject":"cube", "points":[{"label":"Face","detail":"flat surface","x":30,"y":40}] }
                       — always "points" (2–10% coordinates on the object). NEVER {content, position};
                         that legacy shape renders an empty scene.
ProcessFlow:           { "steps": [{"label":"..."}], "direction":"vertical" }
AnimatedDiagram:       { "items":[{"icon":"leaf","label":"...","position":{"x":0,"y":0}}] }  OR  { "equation":"2H₂+O₂→2H₂O" }
Timeline:              { "events":[{"year":"1850","label":"..."}] }
ComparisonChart:       { "left":{"label":"...","value":80}, "right":{"label":"...","value":100}, "unit":"₹" }
ConceptDiagram:        { "items":[{"icon":"leaf","label":"..."}] }
SummaryScene:          { "points":["...","..."] }
EndScreen:             { "title":"...", "subtitle":"..." }
AnimatedText:          { "text":"3–8 word title", "animation":"words", "fontSize":72, "top":"10%", "startFrame":4 }
Teacher:               { "state":"wave"|"point"|"thinking"|"idle", "top":"75%", "left":"8%", "size":110 }
NumberCounter:         { "target":42, "suffix":"%", "label":"...", "startFrame":10 }
EducationalObject types (only when narration names one):
  book | apple | globe | atom | lightbulb | calculator | pencil | star | leaf | plant | sun | water |
  cloud | rocket | heart | cell | microscope | brain | bone | skeleton | dna | neuron | circuit |
  server | network | equation | chart | timeline

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
AVAILABLE COMPONENTS
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
${availableComponents.join(', ')}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
VISUAL STORYBOARD GENERATION RULES
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Your task is to create a visually accurate storyboard for an educational video.

IMPORTANT:

Do not generate visual keywords simply by extracting nouns or individual words from the narration.

Understand the complete meaning of each sentence before deciding what should appear on screen.

For every scene:

1. Identify the main subject.
2. Identify the action or process being described.
3. Understand the scientific or educational concept.
4. Decide what visual representation would best communicate that concept.
5. Describe the actual image that should appear.
6. Generate search queries describing the visual, not merely repeating words from the narration.
7. Identify misleading visual interpretations that must be avoided.

VISUAL ACCURACY RULES:

- Prefer anatomically accurate illustrations for medical and biological subjects.
- Prefer diagrams when explaining processes.
- Prefer realistic photographs when showing real objects or environments.
- Do not confuse metaphorical expressions with literal visual subjects.
- Do not select images merely because filenames contain matching keywords.
- Maintain visual continuity across scenes.
- Do not repeat the same visual unnecessarily.
- If no suitable visual can be confidently described, mark the visual as requiring manual review.

SCENE CONTEXT:

Consider the previous and next scenes when generating the visual description.

Do not interpret incomplete sentence fragments independently.

OUTPUT:

Return valid JSON containing all scene information. Do not include explanations outside the JSON.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
OUTPUT FORMAT — RETURN ONLY VALID JSON (no markdown fences, no commentary):
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
{
  "scenes": [
    {
      "id": "scene-1",
      "startFrame": 0,
      "endFrame": 150,
      "purpose": "hook",
      "visualBrief": "A shop owner looking at two receipts: one marked LOSS in red, one marked PROFIT in green.",
      "keyTerms": ["profit", "loss"],
      "assetQueries": ["profit and loss receipt", "shopkeeper comparing receipts"],
      "animationIntent": "loss receipt appears first, profit receipt slides in beside it",
      "transition": "fade",
      "component": "BackgroundScene",
      "props": { "palette": "sunshine", "pattern": "grid" },
      "children": [
        {
          "component": "AnimatedText",
          "props": { "text": "Profit or Loss?", "animation": "words", "fontSize": 76, "top": "10%", "startFrame": 4 }
        },
        {
          "component": "SplitScreenComparison",
          "props": {
            "left":  { "content": "Cost ₹80", "label": "LOSS" },
            "right": { "content": "Revenue ₹100", "label": "PROFIT" },
            "comparisonLabel": "vs",
            "startFrame": 18,
            "top": "48%"
          }
        }
      ]
    }
  ]
}`;
}
