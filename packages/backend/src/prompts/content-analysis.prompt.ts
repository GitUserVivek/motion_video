import type { ContentAnalysis } from '@edumotion/shared';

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
