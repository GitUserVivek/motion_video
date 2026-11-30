
# Universal Video Generation Quality Improvement Instructions

## Objective

Improve the existing AI video-generation pipeline so it consistently
produces professional-quality, visually engaging, narratively accurate
videos for ANY topic entered by a user.

The system must be topic-independent.

It should work with:
- Educational explainers
- Technical tutorials
- Software and product demonstrations
- Business presentations
- Marketing and promotional videos
- Historical documentaries
- Science and technology videos
- News and informational videos
- Storytelling and narrative videos
- Social media content
- Concept explanations
- Process demonstrations
- Any other valid user-provided subject

IMPORTANT:

Do not implement fixes specifically for the topic in the currently
reviewed video.

The current output is an example used to identify weaknesses in the
generation pipeline.

Fix the underlying systems responsible for these weaknesses so that
future videos benefit regardless of their subject.

Preserve the existing project architecture and Remotion Motion Design
Skill. Do not unnecessarily rewrite working modules.

---

# 1. ROOT CAUSE ANALYSIS

Before modifying the code, inspect the entire video-generation pipeline.

Identify how the system currently performs:

1. User prompt interpretation.
2. Script and narration generation.
3. Content analysis.
4. Storyboard generation.
5. Scene selection and segmentation.
6. Visual concept selection.
7. Asset discovery and retrieval.
8. Asset relevance verification.
9. Scene composition.
10. Animation generation.
11. Subtitle generation.
12. Timing and synchronization.
13. Remotion composition generation.
14. Video rendering.
15. Output validation and reporting.

Find the actual root causes behind the observed quality problems.

Do not fix only the current rendered output.

Do not introduce topic-specific conditions such as:

- If the topic is photosynthesis, create a leaf.
- If the topic is chemistry, create molecules.
- If the topic is business, create a dashboard.

Instead, build a reusable system that understands the supplied content
and determines which visual representation is appropriate.

---

# 2. IMPROVE TOPIC UNDERSTANDING

The generation pipeline must understand the user's subject before
creating the storyboard.

Do not treat the input as a collection of keywords.

Build a content-understanding stage that extracts:

- Main subject.
- Subtopics.
- Important entities.
- Concepts.
- Relationships between concepts.
- Processes and workflows.
- Cause-and-effect relationships.
- Comparisons.
- Chronological events.
- Supporting evidence.
- Important facts.
- Key takeaways.
- Narrative progression.

The extracted information must preserve the original meaning.

For example, when the source describes a process, identify the
individual steps and their relationships.

When it describes a comparison, identify the actual differences.

When it describes a historical event, identify the timeline.

When it describes a technical concept, identify its architecture,
components, dependencies, and interactions.

When it describes a story, preserve its characters, events,
continuity, and narrative progression.

Do not force all topics into the same content structure.

## Acceptance criteria

- The system understands complete concepts rather than isolated words.
- Related information stays together.
- Important relationships are preserved.
- No unsupported concepts are introduced.
- The generated storyboard reflects the actual source material.

---

# 3. IMPROVE STORYBOARD GENERATION

The storyboard generator must be topic-independent and content-driven.

Do not use a fixed scene template for every video.

Do not force every video into a predefined number of scenes.

Do not generate generic cards simply because the source contains
multiple keywords.

Determine scene boundaries from:

- Changes in subject.
- Narrative progression.
- New concepts.
- Important explanations.
- Logical transitions.
- Changes in time or location.
- Comparisons.
- Process stages.
- Major conclusions.

For every scene, define:

1. Scene purpose.
2. Main message.
3. Narration or on-screen text.
4. Important information to communicate.
5. Appropriate visual representation.
6. Visual hierarchy.
7. Background and composition.
8. Entrance animation.
9. Emphasis animation.
10. Exit animation.
11. Estimated duration.
12. Relationship with surrounding scenes.

Each scene must communicate one coherent idea or a closely
related group of ideas.

Avoid:
- Fragmented labels.
- Repeated information.
- Random keyword cards.
- Unnecessary text.
- Generic placeholder layouts.
- Visuals unrelated to narration.
- Arbitrary scene divisions.

The storyboard should tell a coherent visual story.

## Adaptive scene selection

Choose scene structures based on the actual content.

Possible visual structures include:

- Typography-led scenes.
- Illustrations.
- Infographics.
- Process diagrams.
- Timelines.
- Comparisons.
- Maps.
- Data visualizations.
- UI demonstrations.
- Code demonstrations.
- Architectural diagrams.
- Character-driven scenes.
- Product showcases.
- Before-and-after transformations.
- Environmental scenes.
- Narrative sequences.
- 3D visualizations.

These are available visual patterns, not mandatory templates.

Select the most appropriate pattern for each scene.

---

# 4. ENSURE NARRATION AND VISUAL CONSISTENCY

This is one of the most important requirements.

Every visual must communicate the same idea as the narration
at that moment.

Implement a semantic alignment validation stage.

For every scene:

- Read its narration.
- Identify the message being communicated.
- Inspect the selected visual.
- Verify that the visual represents that message.
- Check whether the visual introduces an unrelated concept.
- Check whether important information is missing.

Reject a scene when its visual does not support its narration.

Do not use an interesting-looking visual merely because
it is visually attractive.

Visual storytelling must support content, not replace it.

The same principle applies to:

- Educational explanations.
- Technical architecture.
- Product demonstrations.
- Historical storytelling.
- Business presentations.
- Marketing claims.
- Data-driven content.

---

# 5. IMPROVE VISUAL ASSET SELECTION

The asset retrieval pipeline must verify actual visual relevance.

Do not trust search-result titles or descriptions alone.

For every retrieved asset:

1. Inspect its actual content.
2. Compare it with the requested visual concept.
3. Verify its relevance to the scene.
4. Check image quality.
5. Check aspect ratio.
6. Check transparency and background compatibility.
7. Check licensing and usage rights.
8. Reject unrelated assets.

Do not insert unrelated stock images just to fill empty space.

## Asset selection strategy

Use the following priority based on the content:

1. Existing project assets that are actually relevant.
2. Relevant verified external assets.
3. Custom SVG/vector illustrations.
4. Generated illustrations or images.
5. Carefully designed animated graphics.

Use appropriate combinations rather than assuming every scene
requires an external image.

Build a reusable asset-relevance validation mechanism.

When an asset is irrelevant, reject it instead of forcing it
into the composition.

---

# 6. IMPROVE VISUAL COMPOSITION

Avoid the repeated pattern of:

- Pastel background.
- Centered heading.
- Three cards.
- Generic icons.
- Subtitle at the bottom.

That is not professional motion design.

Create visual variety while maintaining a consistent design language.

Every scene should have:

- One primary focal point.
- A clear visual hierarchy.
- Appropriate supporting elements.
- Balanced spacing.
- A deliberate composition.
- Proper contrast.
- Mobile-readable typography.

Do not leave large unused areas unless the scene intentionally
uses negative space as part of its design.

Do not overcrowd the canvas.

Choose the composition based on the information being presented.

The visual design should make the content easier to understand.

---

# 7. IMPROVE INFORMATION VISUALIZATION

Implement reusable visualization components.

Potential components:

- ProcessFlow
- Timeline
- ComparisonLayout
- DataChart
- Infographic
- ArchitectureDiagram
- RelationshipGraph
- BeforeAfter
- StatisticsDisplay
- ImageComposition
- CharacterScene
- CodePanel
- MapVisualization
- ProductShowcase
- TypographyScene

These components must be configurable and reusable.

Do not force unrelated content into charts or diagrams.

Only generate a chart when the source contains appropriate quantitative
data.

Never invent:
- Statistics.
- Percentages.
- Measurements.
- Survey results.
- Performance improvements.
- Dates.
- Financial values.
- Scientific claims.
- Testimonials.

When quantitative information is unavailable, use a qualitative
visualization instead.

Any factual claims introduced beyond the original user-provided
material must be verified and traceable to reliable sources.

---

# 8. IMPROVE TEXT AND TYPOGRAPHY

Do not convert individual extracted words into separate cards.

Understand the complete semantic phrase before deciding
how text should be displayed.

Use:

- Large display headlines.
- Readable supporting text.
- Compact labels.
- Selective emphasis.
- Appropriate line breaks.
- Consistent alignment.
- Meaningful text hierarchy.

Prevent:

- Duplicate text.
- Incomplete sentences.
- Repeated labels.
- Unnecessary descriptions.
- Tiny text.
- Text overflow.
- Inconsistent typography.
- Excessive text on screen.

For multilingual content:

- Preserve the original language and meaning.
- Use fonts that support the selected script.
- Avoid broken glyphs.
- Check text shaping and line wrapping.
- Preserve punctuation.
- Verify captions against the actual narration.
- Do not automatically translate or rewrite the user's content.

---

# 9. IMPROVE SUBTITLE GENERATION

Build a reusable subtitle-generation pipeline.

Subtitles must be generated from the canonical narration transcript.

Requirements:

1. Preserve the actual spoken content.
2. Use audio timestamps where available.
3. Break captions at meaningful phrase boundaries.
4. Prefer complete clauses and sentences.
5. Avoid unnatural segmentation.
6. Avoid excessive words per caption.
7. Keep captions readable on mobile.
8. Use consistent positioning.
9. Maintain sufficient contrast.
10. Synchronize with the audio.

Do not create independent and potentially contradictory text
versions for the storyboard, SRT, and subtitle renderer.

Maintain a canonical transcript and subtitle data structure.

Allow subtitle phrases to continue naturally across scene boundaries.

The visual scene boundary must not force an unnatural subtitle boundary.

Validate synchronization using actual rendered video and audio.

---

# 10. IMPROVE MOTION DESIGN

Follow the attached Remotion Motion Design Skill.

Use the supplied reference video as the visual style reference.

Maintain:

- Strong typography.
- Deliberate compositions.
- Consistent visual language.
- Restrained color palettes.
- Interesting geometric elements.
- Purposeful movement.
- Designed transitions.
- Appropriate visual depth.

Avoid:

- Generic slideshow transitions.
- Constant zooming.
- Random movement.
- Unnecessary bouncing.
- Excessive gradients.
- Excessive shadows.
- Decorative elements without purpose.
- Repetitive entrance animations.

Use animation according to the purpose of each element.

Suggested techniques:

- Masked reveals.
- Shape wipes.
- Staggered entrances.
- Controlled scaling.
- Spring-based movement.
- Directional motion.
- Progressive drawing.
- Spatial transitions.
- Element transformations.
- Layered compositions.

All animation must remain frame-driven and deterministic.

Use Remotion APIs such as:

- useCurrentFrame()
- useVideoConfig()
- interpolate()
- spring()
- Sequence
- Series
- AbsoluteFill

Do not rely on CSS animations, browser timers, or nondeterministic
behavior for frame-synchronized effects.

---

# 11. PREVENT EMPTY AND BROKEN SCENES

Implement scene-level rendering validation.

A scene must not be considered complete merely because its
storyboard object or React component exists.

For every scene:

- Verify that the primary visual component renders.
- Verify that its dimensions are correct.
- Verify that it is positioned within the viewport.
- Verify that its opacity is visible when expected.
- Verify that animation timing is valid.
- Verify that assets load successfully.
- Verify that text is not clipped.
- Verify that the scene has meaningful visual content.

Detect:

- Blank scenes.
- Missing images.
- Failed components.
- Invisible charts.
- Zero-size elements.
- Incorrect positioning.
- Off-screen content.
- Broken animations.
- Incorrect sequence durations.

Do not rely exclusively on automated metadata checks.

Inspect actual rendered frames.

---

# 12. IMPROVE TIMING AND PACING

Scene timing must be content-driven.

Do not allocate equal duration to all scenes.

Consider:

- Narration duration.
- Information density.
- Visual complexity.
- Animation duration.
- Time needed to understand a concept.
- Importance of the information.
- Transition requirements.

Avoid scenes that remain static for too long without purpose.

Avoid transitions that make the narration feel rushed.

Preserve the complete narration unless the user explicitly
requests editing or summarization.

Do not truncate important information to fit arbitrary scene durations.

---

# 13. SEPARATE TECHNICAL VALIDATION FROM EDITORIAL VALIDATION

A successful MP4 render does not mean a successful video.

Implement two independent quality-validation stages.

## A. Technical validation

Check:

- Resolution.
- Frame rate.
- Duration.
- Codec.
- Audio presence.
- Audio integrity.
- Missing media.
- Rendering errors.
- Blank frames.
- Frozen frames.
- Scene boundaries.
- Subtitle timing.
- File integrity.

## B. Editorial validation

Check:

- Narrative consistency.
- Visual-to-narration alignment.
- Topic accuracy.
- Information completeness.
- Storyboard quality.
- Visual relevance.
- Asset quality.
- Composition.
- Typography.
- Motion quality.
- Pacing.
- Repeated content.
- Unsupported claims.
- Overall visual coherence.

Both validations must pass before the video is marked complete.

---

# 14. IMPROVE THE QUALITY REVIEW PIPELINE

After rendering, automatically extract representative frames.

Inspect:

- Opening frame.
- Ending frame.
- Several frames from every scene.
- Frames during important animations.
- Transition boundaries.
- Frames with captions.
- Frames with charts or diagrams.

Do not inspect only one frame per scene.

Where possible, run actual video playback analysis to identify
motion-related defects that still images cannot detect.

Generate a structured quality report containing:

- Scene number.
- Timestamp.
- Issue category.
- Severity.
- Description.
- Probable root cause.
- Recommended fix.
- Validation result.

Classify defects as:

- Critical: misleading content, missing scenes, blank scenes,
  incorrect narration alignment.
- High: irrelevant visuals, broken diagrams, unreadable text.
- Medium: poor composition, inconsistent spacing, weak transitions.
- Low: minor decorative or stylistic inconsistencies.

Do not report an issue as fixed until a new render has been inspected.

---

# 15. REQUIRED IMPLEMENTATION WORKFLOW

Follow this workflow for all videos generated by the project.

## Phase A: Input analysis

Understand the user's prompt, subject, script, desired style,
language, duration, and target platform.

Do not make assumptions that change the user's intended content.

## Phase B: Content understanding

Extract concepts, relationships, facts, events, workflows,
and narrative structure.

## Phase C: Storyboard generation

Generate a content-specific storyboard.

Do not use a fixed scene template.

## Phase D: Storyboard validation

Verify narration-to-visual alignment, content completeness,
and logical progression.

## Phase E: Visual asset selection

Find or create relevant assets and validate them.

## Phase F: Scene implementation

Build the scenes using reusable components and the existing
Remotion architecture.

## Phase G: Preview rendering

Render representative frames and low-cost previews.

## Phase H: Visual inspection

Inspect actual frames and animation sequences.

## Phase I: Quality correction

Fix the detected root causes and render again.

## Phase J: Final validation

Run technical and editorial validation independently.

## Phase K: Final output

Provide:

- Final video.
- Render settings.
- Final storyboard.
- Validation report.
- Quality report.
- List of corrections.
- Remaining known issues.

---

# 16. GENERIC ACCEPTANCE CRITERIA

The video-generation system is considered improved only when:

[ ] It handles different topics without topic-specific hardcoding.

[ ] It understands complete concepts and relationships.

[ ] It generates content-specific storyboards.

[ ] Scene boundaries follow narrative meaning.

[ ] Visuals accurately represent the narration.

[ ] It selects suitable visual representations.

[ ] It rejects irrelevant external assets.

[ ] It does not invent statistics or unsupported claims.

[ ] It avoids fragmented keyword-based cards.

[ ] It generates varied scene compositions.

[ ] It maintains readable typography.

[ ] It supports multilingual content.

[ ] Subtitles remain accurate and synchronized.

[ ] It prevents empty and broken scenes.

[ ] Scene timing follows actual content.

[ ] Animation is frame-driven and deterministic.

[ ] Technical validation works.

[ ] Editorial validation works.

[ ] Actual rendered frames are inspected.

[ ] Complete rendered video is reviewed.

[ ] Detected defects are corrected and revalidated.

[ ] Existing project architecture is preserved wherever practical.

---

# 17. FINAL INSTRUCTIONS TO THE DEVELOPMENT AGENT

Do not implement a topic-specific solution.

Do not hardcode the scenes, entities, diagrams, or assets
from the currently reviewed video.

Do not simply add more predefined templates.

Improve the underlying content-understanding and video-generation
architecture so it adapts to arbitrary user input.

Prioritize reusable improvements to:

1. Content understanding.
2. Storyboard generation.
3. Semantic visual selection.
4. Asset relevance validation.
5. Scene composition.
6. Text generation.
7. Subtitle synchronization.
8. Animation generation.
9. Rendering validation.
10. Editorial quality assessment.

First inspect the existing codebase and identify which modules
are responsible for each problem.

Prefer improving existing modules over introducing duplicate systems.

Implement the changes incrementally and test them.

Use the current reviewed output as a regression test, not as
a template for all future videos.

Also test using at least three substantially different content
categories to verify that the pipeline is genuinely topic-independent.

The final goal is not to make every video look identical.

The goal is to make every video feel intentionally designed
for its own subject while maintaining the visual quality,
consistency, and animation standards established by the
Remotion Motion Design Skill and reference video.

A successful render is not the definition of a successful video.

Content accuracy, visual storytelling, composition, pacing,
and professional execution are equally important.

output : link : https://cover-ended-growing.ngrok-free.dev/output/3b085553-579f-4c50-a6cb-4a23f73c75b9/