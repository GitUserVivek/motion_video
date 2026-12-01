// ===== packages/backend/src/prompts/content-analysis.prompt.ts =====
import { languageName, normalizeLanguage, type ContentAnalysis, type VideoConfig } from '@edumotion/shared';

/**
 * Ask the local model to understand the narration before it plans pictures.
 *
 * The output is consumed by the storyboard prompt, the scene director, asset
 * discovery and validation, so the schema is strict and the model is told not to
 * wrap the JSON in markdown.
 *
 * Key improvement over the previous version:
 * - Extracts narrative structure (processes, comparisons, timelines, relationships)
 *   not just isolated key terms.
 * - Preserves the script's original language for terms and quotes.
 * - Maps each idea to a concrete visual pattern rather than a generic icon.
 * - Captures cause-and-effect and step sequences so the storyboard can follow
 *   the narration's own logic rather than a fixed template.
 */
export function buildContentAnalysisPrompt(input: {
  topic?: string;
  script?: string;
}): string {
  const script = input.script?.trim();
  const topic = input.topic?.trim();

  const source = script
    ? `APPROVED NARRATION (the only source of truth — analyse this, do not rewrite it):\n${script}`
    : `TOPIC (no narration yet; infer carefully and mark uncertain claims):\n${topic ?? ''}`;

  return `You are a precise educational content analyst. Read the material below once, then return ONE JSON object that describes what this video is actually about.

Do not write a script. Do not give advice. Do not use markdown fences.

${source}

Return this exact shape (all keys required, arrays may be empty):
{
  "topic": "one specific phrase, e.g. 'profit and loss in a small business'",
  "domain": "one of: business | biology | physics | chemistry | history | mathematics | technology | geography | health | language | arts | general",
  "subtopics": ["2–5 specific subtopics derived from the narration itself, not from general knowledge about the domain"],
  "audience": "who this is for, e.g. 'school students aged 12–14'",
  "learningObjectives": ["2–4 things the viewer should be able to understand or do after watching"],
  "narrativeStructure": {
    "type": "one of: process | comparison | definition | timeline | argument | story | explanation | mixed",
    "description": "one sentence describing how the narration is organised",
    "steps": ["for a process or timeline: the ordered steps exactly as the narration describes them; empty for other types"],
    "sides": ["for a comparison: the two or more things being compared, e.g. 'profit' and 'loss'; empty for other types"],
    "keyArgument": "for an argument or explanation: the central claim; empty for other types"
  },
  "entities": [
    {
      "name": "a person, place, organisation or object named in the narration",
      "type": "person | place | organisation | object | concept",
      "role": "what role this entity plays in the narration"
    }
  ],
  "relationships": [
    {
      "from": "term or entity",
      "relation": "causes | is part of | leads to | contrasts with | depends on | produces | is an example of",
      "to": "term or entity"
    }
  ],
  "keyTerms": [
    {
      "term": "exact word or phrase from the narration",
      "meaning": "one plain-language sentence",
      "synonyms": ["other words the narration uses for it"],
      "visualCandidates": ["specific drawable object or diagram type that genuinely represents this term — never use 'idea', 'concept' or 'information'"]
    }
  ],
  "visualPatterns": [
    {
      "scene": "which part of the narration this covers (e.g. 'opening hook', 'step 2: water absorption', 'comparison of profit vs loss')",
      "pattern": "one of: process-flow | comparison | timeline | definition | data-chart | diagram | character-scene | text-only | hook | summary",
      "rationale": "one sentence explaining why this pattern fits the narration at this point"
    }
  ],
  "claims": [
    {
      "text": "the exact sentence containing a number, date, formula or statistic — copied verbatim",
      "kind": "number | percentage | date | formula | statistic | other",
      "value": "the number/date/formula as written",
      "status": "unverified",
      "source": "",
      "note": "what must be checked"
    }
  ],
  "visualStyle": "specific visual language that fits this domain, e.g. 'infographic with receipts and ledgers for business finance'",
  "exampleIdeas": ["concrete analogy or example from the narration that could be illustrated"],
  "researchNeeded": false,
  "researchNotes": [],
  "confidence": 0.0
}

STRICT RULES:
1. Derive EVERYTHING from the material above. Never add facts from general knowledge.
2. Quote narration sentences verbatim — never translate, paraphrase or reword them.
3. Assign "domain" from the main subject. A passing mention of a computer does not make a business video "technology".
4. "narrativeStructure.steps" must follow the narration's own order; never invent steps.
5. "narrativeStructure.sides" must name the actual things being compared, not abstract labels.
6. "visualCandidates" must name things that can be drawn: 'profit-and-loss ledger', 'water cycle diagram', 'neuron firing sequence'. Never 'business concept' or 'abstract idea'.
7. "visualPatterns" must map to real narration segments, not to a generic template.
8. For "claims": copy the sentence exactly as written. Never invent a source. Status is always "unverified" unless the material provides a citation.
9. "confidence" is your honest 0–1 score for how well you understood the material.
10. Output only the JSON object — no markdown, no commentary.`;
}

/** Compact context inserted into the script-generation prompt. */
export function formatContentAnalysisForScript(analysis: ContentAnalysis): string {
  const objectives = analysis.learningObjectives.slice(0, 4);
  const terms = analysis.keyTerms.slice(0, 8);
  const facts = analysis.claims
    .filter((claim) => claim.status === 'supported' && claim.source)
    .slice(0, 6);

  const lines = [
    `TOPIC: ${analysis.topic}`,
    `DOMAIN: ${analysis.domain}`,
    `AUDIENCE: ${analysis.audience}`,
  ];

  if (objectives.length > 0) {
    lines.push(`LEARNING OBJECTIVES:\n${objectives.map((item) => `- ${item}`).join('\n')}`);
  }
  if (terms.length > 0) {
    lines.push(
      `KEY TERMS (use these accurately):\n${terms
        .map((item) => `- ${item.term}: ${item.meaning}`)
        .join('\n')}`,
    );
  }
  if (facts.length > 0) {
    lines.push(
      `VERIFIED FACTS (the only numbers/statistics you may use):\n${facts
        .map((claim) => `- ${claim.text}${claim.source ? ` [${claim.source}]` : ''}`)
        .join('\n')}`,
    );
  } else {
    lines.push(
      'VERIFIED FACTS: none supplied. Do NOT invent statistics or precise numbers; explain qualitatively or use a concrete example.',
    );
  }

  return lines.join('\n');
}

/** Compact context inserted into the storyboard prompt. */
export function formatContentAnalysisForStoryboard(analysis: ContentAnalysis): string {
  const terms = analysis.keyTerms.slice(0, 10);
  const objectives = analysis.learningObjectives.slice(0, 4);
  const examples = analysis.exampleIdeas.slice(0, 4);
  const facts = analysis.claims
    .filter((claim) => claim.status === 'supported')
    .slice(0, 6);

  // Pull extended fields if present (the new schema adds them; old analyses may not have them)
  const narrative = (analysis as ContentAnalysis & {
    narrativeStructure?: {
      type?: string;
      description?: string;
      steps?: string[];
      sides?: string[];
      keyArgument?: string;
    };
    entities?: Array<{ name: string; type: string; role: string }>;
    relationships?: Array<{ from: string; relation: string; to: string }>;
    visualPatterns?: Array<{ scene: string; pattern: string; rationale: string }>;
  });

  const lines = [
    `TOPIC: ${analysis.topic}`,
    `DOMAIN: ${analysis.domain}`,
    `AUDIENCE: ${analysis.audience}`,
    `VISUAL STYLE: ${analysis.visualStyle}`,
  ];

  // Narrative structure — the most important addition for scene planning
  if (narrative.narrativeStructure) {
    const ns = narrative.narrativeStructure;
    lines.push(`NARRATIVE STRUCTURE: ${ns.type ?? 'mixed'} — ${ns.description ?? ''}`);
    if (ns.steps && ns.steps.length > 0) {
      lines.push(`STEPS (follow this order exactly):\n${ns.steps.map((s, i) => `  ${i + 1}. ${s}`).join('\n')}`);
    }
    if (ns.sides && ns.sides.length > 0) {
      lines.push(`COMPARISON SIDES: ${ns.sides.join(' vs ')}`);
    }
    if (ns.keyArgument) {
      lines.push(`CENTRAL ARGUMENT: ${ns.keyArgument}`);
    }
  }

  // Entities and relationships — give the director concrete things to depict
  if (narrative.entities && narrative.entities.length > 0) {
    lines.push(
      `ENTITIES (things named in the narration):\n${narrative.entities
        .slice(0, 6)
        .map((e) => `- ${e.name} (${e.type}): ${e.role}`)
        .join('\n')}`,
    );
  }
  if (narrative.relationships && narrative.relationships.length > 0) {
    lines.push(
      `RELATIONSHIPS (use these to build diagrams and comparisons):\n${narrative.relationships
        .slice(0, 6)
        .map((r) => `- ${r.from} ${r.relation} ${r.to}`)
        .join('\n')}`,
    );
  }

  if (objectives.length > 0) {
    lines.push(`LEARNING OBJECTIVES:\n${objectives.map((item) => `- ${item}`).join('\n')}`);
  }

  if (terms.length > 0) {
    lines.push(
      `KEY TERMS AND APPROPRIATE IMAGERY:\n${terms
        .map((item) => {
          const visuals = item.visualCandidates.length > 0
            ? ` → usable visuals: ${item.visualCandidates.join(', ')}`
            : '';
          return `- ${item.term}: ${item.meaning}${visuals}`;
        })
        .join('\n')}`,
    );
  }

  // Visual patterns — a scene-level blueprint derived from the narration itself
  if (narrative.visualPatterns && narrative.visualPatterns.length > 0) {
    lines.push(
      `SUGGESTED VISUAL PATTERNS (by narration segment):\n${narrative.visualPatterns
        .slice(0, 8)
        .map((vp) => `- "${vp.scene}": ${vp.pattern} — ${vp.rationale}`)
        .join('\n')}`,
    );
  }

  if (examples.length > 0) {
    lines.push(`EXAMPLE IDEAS (from the narration):\n${examples.map((item) => `- ${item}`).join('\n')}`);
  }
  if (facts.length > 0) {
    lines.push(
      `FACTS THAT MAY BE SHOWN OR QUOTED:\n${facts
        .map((claim) => `- ${claim.text}${claim.source ? ` [${claim.source}]` : ''}`)
        .join('\n')}`,
    );
  }

  return lines.join('\n');
}


// ===== packages/backend/src/prompts/script-generate.prompt.ts =====

/**
 * The narration language is a hard requirement, not a hint. A small local model
 * happily ignores "language: mr" and answers in English, and when it does write
 * Devanagari it translates the English prompt word for word, which produces
 * sentences such as "पानांवर तुमच्यासाठी अंधार नसलेले असताना" and invented words
 * such as "पालंड". So a Marathi run gets a real writing guide: grammar and
 * agreement rules, vocabulary rules, an example of the required prose, and a
 * self-check, placed before the generic English style instructions.
 */
export function languageRules(language: string): string {
  if (normalizeLanguage(language) === 'mr') {
    return `LANGUAGE (MANDATORY): Write the entire narration in Marathi (मराठी) using Devanagari script. Never write the narration in English and never transliterate Marathi into Latin letters. The structure and content rules below still apply; the English style habits do not.

MARATHI WRITING GUIDE — follow every rule here:

1. COMPOSE IN MARATHI, DO NOT TRANSLATE
- The content brief below may be in English. Take only its facts and ideas, then write original Marathi sentences for a Maharashtra school student.
- Never translate an English sentence word for word. Say it the way a Marathi teacher would say it out loud, even when the Marathi sentence uses completely different words.
- Do not build phrases by stacking Marathi words in English order. The verb belongs at the end of the clause: "वनस्पती सूर्यप्रकाशाच्या मदतीने अन्न तयार करते", not "वनस्पती तयार करते अन्न सूर्यप्रकाशाच्या मदतीने".
- Do not invent Marathi words. If you do not know the standard Marathi word for a scientific term, use the familiar English term written in Devanagari (क्लोरोफिल, क्लोरोप्लास्ट, कार्बन डायऑक्साइड, ऑक्सिजन) or the everyday Marathi word (पान, मूळ, अन्न, हवा, पाणी).

2. GRAMMAR
- Match every verb to its subject: वनस्पती ... तयार करतात (plural), पान ... तयार करते (neuter singular), पाणी ... वाहते (neuter singular), मुळे ... शोषून घेतात (plural). Do not use a plural verb with a singular subject or the reverse.
- Use correct case endings and do not guess them: पानांमध्ये (inside the leaves), पानांवर (on the leaves), पानांद्वारे (through the leaves), वनस्पतीला (to the plant), वनस्पतींचे (of the plants).
- Keep pronouns consistent with the noun they replace: पान is neuter (ते), वनस्पती is feminine (ती), रेणू is masculine (तो).
- Many abstract nouns are feminine and take ही/ती: ही प्रक्रिया, ही पद्धत, ही ऊर्जा, ही अवस्था, ही रचना. Never write "हे प्रक्रिया" or "ते पद्धत".
- Use standard school-textbook Marathi, the language of a Maharashtra state-board lesson, not heavy Sanskritised prose and not Hindi.

3. SPOKEN STYLE
- Address the viewer as तुम्ही and use आपण for "we"/"you and I". Pick one form for the whole script and keep it.
- Use short spoken sentences of 8-16 words.
- Use Marathi connectors instead of English ones: कारण (because), म्हणजे (that means), उदाहरणार्थ (for example), त्यामुळे (therefore), म्हणून (so), कल्पना करा (imagine), पण (but), आणि (and).
- Avoid English words where a common Marathi word exists; keep only technical terms that Marathi speakers actually use in English.

4. PUNCTUATION AND NUMBERS
- End every sentence with the danda (।), or with ? or ! for questions and exclamations, and put a space after it.
- Write numbers as spoken Marathi words (दोन, तीन, दहा), never as digits.

5. SELF-CHECK BEFORE ANSWERING
Read every sentence back once and fix it if any answer is "no":
- Does the verb agree with its subject?
- Is every word a real, correctly spelt Marathi word?
- Would a Marathi teacher say this exact sentence out loud?
- Is it a Marathi sentence, or an English sentence with Marathi words in it?

EXAMPLE OF THE REQUIRED GRAMMAR AND TONE (the topic is पाण्याच्या तीन अवस्था — copy the grammar and the spoken tone, never this content):
बर्फ वितळल्यावर पाणी होते, हे तुम्ही पाहिले असेल; पण तेच पाणी वाफेत का बदलते?
आपल्याभोवतीचे पाणी तापमानानुसार तीन अवस्थांमध्ये राहू शकते.
थंडीत ते बर्फासारखे घट्ट होते, साध्या तापमानात द्रव राहते, आणि उकळल्यावर वाफ होऊन हवेत मिसळते.
कारण तापमान वाढल्यावर पाण्याच्या रेणूंना एकमेकांना जवळ ठेवणारे बल कमकुवत होते.
उदाहरणार्थ, ग्लासमधील बर्फ वितळताना त्याचे रेणू सुटतात आणि पाणी वाहू लागते.
म्हणूनच पाण्याची अवस्था ठरवणारा खरा घटक म्हणजे तापमान.`;
  }
  return `LANGUAGE (MANDATORY): Write the entire narration in ${languageName(language)}.`;
}

export function buildScriptGeneratePrompt(
  topic: string,
  durationSeconds: number,
  language: string,
  analysis?: ContentAnalysis,
): string {
  const wordCount = Math.round(durationSeconds * 2.5);
  const sentenceCount = Math.max(6, Math.round(durationSeconds / 7));
  const analysisBlock = analysis ? formatContentAnalysisForScript(analysis) : '';

  return `You are an expert educational content creator. Write a professional, engaging educational script for a ${durationSeconds}-second explainer video about: ${topic}

${languageRules(language)}

${analysisBlock ? `CONTENT BRIEF (derived from the actual subject):\n${analysisBlock}\n` : ''}

STRUCTURE REQUIREMENTS (MANDATORY):
1. HOOK (First 1-2 sentences): Start with a surprising fact, thought-provoking question, common misconception, or relatable situation to grab attention and create curiosity.
2. INTRODUCTION (Next 1-2 sentences): Introduce the main concept and why it matters. Explain what we'll learn.
3. MAIN EXPLANATION (Middle sentences): Break down the concept progressively from simple to complex. Use the following techniques:
   - Explain WHY things happen, not just WHAT happens
   - Use real-world examples and analogies from the content brief
   - Include a number, date or statistic ONLY when it appears in VERIFIED FACTS; otherwise explain the idea qualitatively
   - Show cause-and-effect relationships
   - Use step-by-step reasoning
4. PRACTICAL APPLICATION (1-2 sentences): Show how this knowledge is useful in real life.
5. CONCLUSION (Final 1-2 sentences): End with a memorable takeaway, summary, or call-to-action.

CONTENT REQUIREMENTS:
- ${sentenceCount} to ${sentenceCount + 2} sentences total, about ${wordCount} words
- One sentence per line
- Every sentence ends with a period, question mark, or exclamation mark
- Short, spoken sentences: 8-18 words each
- Use natural, conversational language with contractions
- Use everyday words, avoid jargon (or explain it immediately)
- Include at least ONE analogy or concrete real-world example
- Include at least ONE "why" or "how" explanation
- Never invent statistics, dates, sources, formulas or precise numbers. If you are unsure, describe the idea without the number.
- Progress from basic to advanced understanding

STYLE REQUIREMENTS:
- Write like you're talking to a curious friend
- Use "you" and "we" to create connection
- Use active voice, not passive
- Use vivid, descriptive language
- Vary sentence length and structure
- Avoid repetition
- No markdown, no headings, no bullet points, no numbering
- No emoji, no stage directions, no notes
- Do NOT begin with "In this video", "Welcome", "Hello", or "Today we'll"

EDUCATIONAL TECHNIQUES TO USE:
- Pose questions to the viewer
- Use comparisons ("like", "similar to")
- Explain benefits and importance
- Use the word "imagine" to create mental pictures
- Use "because" to explain causes
- Use "so that" to explain purposes
- Use "for example" to illustrate
- Use "that means" to clarify

STYLE: open with a question or concrete situation, define the idea in plain language, show one example or analogy, explain the cause-and-effect, and close with a takeaway. The exact wording must come from the content brief and the topic — do not reuse a stock example from another subject.

Write the script now in ${languageName(language)}. DO NOT add any explanation, commentary, or markdown. Output ONLY the script sentences, one per line:`;
}

export function buildClaimSafeRewritePrompt(
  script: string,
  claims: string[],
): string {
  return `Rewrite this narration so it no longer states any of the unverified claims below. Keep the same topic, structure and approximate length. Do not add new numbers, dates, statistics, formulas, sources or facts. Replace a removed claim with a qualitative explanation or a concrete example already implied by the script.

UNVERIFIED CLAIMS:
${claims.map((claim) => `- ${claim}`).join('\n')}

SCRIPT:
${script}

Keep the rewritten script in the original language and writing system of the script above.${/[\u0900-\u097F]/.test(script) ? '\nWrite natural Marathi: match verbs to subjects, put the verb at the end of the clause, never translate English word for word, never invent a Marathi word, and end each sentence with ।, ? or !. Numbers are Marathi words, not digits.' : ''}
Return only the rewritten script, one sentence per line, with no markdown or commentary.`;
}

export const SCRIPT_SYSTEM_PROMPT = 'You are an expert educational script writer. You create engaging, accurate, and educational video scripts in the language the user asks for. You write in a conversational, natural style. You always follow the structure: Hook → Introduction → Explanation → Application → Conclusion. You only use facts supplied in the content brief; when no verified fact is supplied you explain qualitatively instead of inventing numbers or sources. You output only the script text with no markdown, headings, or commentary.';


// ===== packages/backend/src/prompts/script-rewrite.prompt.ts =====
/** Marathi rewrites slip back into English word order unless told explicitly. */
const MARATHI_NOTE = `
MARATHI RULES: write real Marathi sentences, never a word-for-word translation. Match every verb to its subject, put the verb at the end of the clause, use correct case endings, use only real Marathi words (a technical term may stay English in Devanagari), and end each sentence with ।, ? or ! followed by a space. Numbers are Marathi words, not digits.`;

export function buildScriptRewritePrompt(content: string, mode: 'improve' | 'preserve'): string {
  const marathi = /[\u0900-\u097F]/.test(content) ? MARATHI_NOTE : '';
  if (mode === 'preserve') {
    return `Review the following script and fix ONLY grammar, punctuation, and spelling errors.
Do NOT change the meaning, structure, or voice of the script.
Keep the script in its original language and writing system (Marathi stays Marathi in Devanagari).${marathi}
Output ONLY the corrected script text with no commentary.

SCRIPT:
${content}`;
  }

  return `Rewrite the following educational video script to improve its:
- Clarity and flow
- Educational engagement
- Sentence structure for text-to-speech readability
- Overall quality

Keep the same topic and key information. Maintain approximately the same length.
Keep the script in its original language and writing system (Marathi stays Marathi in Devanagari).${marathi}
Output ONLY the rewritten script text with no commentary.

ORIGINAL SCRIPT:
${content}`;
}

export const REWRITE_SYSTEM_PROMPT = 'You are a professional educational content editor. You improve scripts for clarity, engagement, and TTS readability without translating them out of their original language. You output only the revised script with no extra commentary.';


// ===== packages/backend/src/prompts/script-validate.prompt.ts =====
/**
 * Devanagari scripts need their own checklist: the model's usual Marathi
 * failure is not a typo but English word order, wrong verb agreement and
 * invented words, and a generic "check grammar" line never catches those.
 */
const MARATHI_CHECKLIST = `
MARATHI CHECKLIST — a sentence is wrong if any answer is "no":
- Does the verb agree with its subject (वनस्पती ... करतात, पान ... करते, पाणी ... वाहते)?
- Is every word a real, correctly spelt Marathi word, or a familiar technical term written in Devanagari? Replace invented words (उदा. पालंड) with the standard Marathi or English-in-Devanagari term.
- Is this a Marathi sentence, or an English sentence translated word for word? Rewrite literal calques as a Marathi teacher would say them.
- Does the clause put its verb at the end, with correct case endings (पानांमध्ये, पानांवर, वनस्पतींचे)?
- Are numbers written as Marathi words, and does every sentence end with ।, ? or ! followed by a space?
Rewrite a broken sentence correctly instead of keeping it.
`;

export function buildScriptValidatePrompt(content: string): string {
  const marathi = /[\u0900-\u097F]/.test(content);
  return `Review the following educational video script. Check for:
1. Grammar and spelling errors
2. Unclear or confusing sentences
3. Sentences that are too long for text-to-speech (over 25 words)
4. Any inappropriate content
${marathi ? MARATHI_CHECKLIST : ''}
If the script is acceptable as-is, return it UNCHANGED.
If it needs fixes, return the corrected version in the same language and writing system as the original.
Output ONLY the script text — no commentary, no explanations.

SCRIPT:
${content}`;
}

export const VALIDATE_SYSTEM_PROMPT = 'You are a professional script editor. You review educational video scripts and fix grammar, clarity, and readability issues. You output only the corrected script text with no commentary.';


// ===== packages/backend/src/prompts/storyboard.prompt.ts =====

export const STORYBOARD_SYSTEM_PROMPT =
  'You are a professional educational video storyboard planner. You output only valid JSON with no markdown fences, no explanation. ' +
  'Every scene MUST have relevant visuals that explain the narration. ' +
  'Use diverse layouts and animations. ' +
  'Separate every array element and every object property with a comma and never leave a trailing comma.';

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


// ===== Inline system prompts moved from services =====

export const CONTENT_ANALYSIS_SYSTEM_PROMPT =
  'You are a precise educational content analyst. Return only valid JSON. ' +
  'Never invent sources or statistics.';

export const VISION_IDENTIFY_PROMPT =
  'Identify this image for an educational video. Return only JSON with ' +
  '{"caption":"one short sentence","keywords":["3-8 concrete visual nouns"]}. ' +
  'Do not identify people by name and do not guess private information.';

export function buildVisionAuditPrompt(label: string, terms: string, narration: string): string {
  return [
    'You are a strict picture editor for an educational video. Look at the image only.',
    `It would illustrate: "${label}".`,
    terms ? `Scene concept words: ${terms}.` : '',
    narration ? `Scene narration: "${narration}".` : '',
    'Answer whether the MAIN subject of the image clearly is that concept.',
    'A shared word in a file name is not enough. Answer false when the image',
    'shows something else, even if it is a nice picture: people or faces, body',
    'parts or medical specimens, animals, vehicles or aircraft, buildings or',
    'roads, machinery, documents, text pages, logos, or an unrelated place.',
    'Answer false for decorative patterns or pictures with no clear subject.',
    'Answer true only when a teacher could point at this image and say "this is',
    'the thing the narration is explaining".',
    'Return only JSON: {"match": true|false, "reason": "max 20 words"}.',
    'If you cannot answer in JSON, describe what the picture shows in one',
    'sentence instead.',
  ]
    .filter(Boolean)
    .join('\n');
}
