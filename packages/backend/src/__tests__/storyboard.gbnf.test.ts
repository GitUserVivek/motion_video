import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { zodToGbnfSchema } from '../storyboard/contracts/schema-to-gbnf.js';

describe('zodToGbnfSchema', () => {
  it('keeps object properties, required keys and enums', () => {
    const schema = z.object({
      title: z.string(),
      purpose: z.enum(['hook', 'define', 'ending']),
      weight: z.number(),
      tags: z.array(z.string()).min(1).max(3),
      note: z.string().optional(),
    });

    expect(zodToGbnfSchema(schema)).toEqual({
      type: 'object',
      properties: {
        title: { type: 'string' },
        purpose: { type: 'string', enum: ['hook', 'define', 'ending'] },
        weight: { type: 'number' },
        tags: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 3 },
        note: { type: 'string' },
      },
      required: ['title', 'purpose', 'weight', 'tags'],
      additionalProperties: false,
    });
  });

  it('unwraps defaults and effects instead of emitting them', () => {
    const schema = z.object({
      language: z.enum(['en', 'mr']).default('en'),
      scenes: z.array(z.object({ id: z.string() })).min(1).refine((value) => value.length > 0),
    });

    const node = zodToGbnfSchema(schema) as unknown as Record<string, unknown>;
    const properties = node['properties'] as Record<string, Record<string, unknown>>;

    expect(properties['language']).toEqual({ type: 'string', enum: ['en', 'mr'] });
    expect(properties['scenes']).toMatchObject({ type: 'array', minItems: 1 });
    expect(node['required']).toEqual(['scenes']);
  });

  it('expresses unions as anyOf and literals as single-value enums', () => {
    const schema = z.object({
      value: z.union([z.string(), z.number()]),
      kind: z.literal('fact'),
    });

    const node = zodToGbnfSchema(schema) as unknown as Record<string, unknown>;
    const properties = node['properties'] as Record<string, Record<string, unknown>>;

    expect(properties['value']).toEqual({
      anyOf: [{ type: 'string' }, { type: 'number' }],
    });
    expect(properties['kind']).toEqual({ type: 'string', enum: ['fact'] });
  });

  it('rejects a stage schema that is not an object', () => {
    expect(() => zodToGbnfSchema(z.array(z.string()))).toThrow(/must be a JSON object/i);
  });
});
