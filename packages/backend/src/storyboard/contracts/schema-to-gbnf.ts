import { z } from 'zod';
import type { GbnfJsonSchema } from 'node-llama-cpp';

/**
 * Zod → JSON schema, restricted to what llama.cpp's grammar compiler accepts.
 *
 * The engine turns this object into a GBNF grammar, so a stage cannot emit a
 * truncated document, a markdown fence, an invented key or a value outside an
 * enum. Only the keywords below are emitted: anything the grammar does not
 * understand (patterns, numeric bounds, formats) is enforced by the Zod parse
 * that runs on the reply instead.
 *
 * `string` pattern/format checks are deliberately dropped: a grammar that
 * rejects a slightly different spelling of a valid answer makes the model loop
 * on tokens it cannot produce, which is worse than validating afterwards.
 */
export type JsonSchemaNode = Record<string, unknown>;

type AnyZod = z.ZodTypeAny;

function isOptional(schema: AnyZod): boolean {
  return (
    schema instanceof z.ZodOptional ||
    schema instanceof z.ZodDefault ||
    schema instanceof z.ZodNullable ||
    schema instanceof z.ZodCatch ||
    schema instanceof z.ZodReadonly
  );
}

function unwrap(schema: AnyZod): AnyZod {
  let current = schema;

  // `.refine()`/`.superRefine()` wrap the shape in `ZodEffects`, whose inner
  // schema lives on `_def.schema`; optional/default/nullable/catch/readonly keep
  // theirs on `_def.innerType`. Both are transparent to a grammar.
  for (let guard = 0; guard < 20; guard++) {
    const def = (current as unknown as { _def: Record<string, unknown> })._def ?? {};
    let next: AnyZod | undefined;

    if (current instanceof z.ZodEffects) {
      next = def['schema'] as AnyZod | undefined;
    } else if (
      current instanceof z.ZodOptional ||
      current instanceof z.ZodNullable ||
      current instanceof z.ZodDefault ||
      current instanceof z.ZodCatch ||
      current instanceof z.ZodReadonly ||
      current instanceof z.ZodBranded
    ) {
      next = def['innerType'] as AnyZod | undefined;
    }

    if (!next) break;
    current = next;
  }

  return current;
}

function objectSchema(schema: z.ZodObject<z.ZodRawShape>): JsonSchemaNode {
  const shape = schema.shape;
  const properties: Record<string, JsonSchemaNode> = {};
  const required: string[] = [];

  for (const [key, value] of Object.entries(shape)) {
    properties[key] = toNode(value as AnyZod);
    if (!isOptional(value as AnyZod)) required.push(key);
  }

  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
  };
}

function arraySchema(schema: z.ZodArray<AnyZod>): JsonSchemaNode {
  // zod keeps array bounds as `minLength`/`maxLength` objects on the def, while
  // strings keep them in `checks`; reading the wrong one silently drops the
  // bound from the grammar.
  const def = schema._def as {
    minLength?: { value: number } | null;
    maxLength?: { value: number } | null;
  };
  const minItems = def.minLength?.value;
  const maxItems = def.maxLength?.value;
  return {
    type: 'array',
    items: toNode(schema.element),
    ...(minItems !== undefined ? { minItems } : {}),
    ...(maxItems !== undefined ? { maxItems } : {}),
  };
}

function stringSchema(schema: z.ZodString): JsonSchemaNode {
  let minLength: number | undefined;
  let maxLength: number | undefined;
  for (const check of schema._def.checks ?? []) {
    const typed = check as { kind: string; value?: number };
    if (typed.kind === 'min' && typeof typed.value === 'number') minLength = typed.value;
    if (typed.kind === 'max' && typeof typed.value === 'number') maxLength = typed.value;
  }
  return {
    type: 'string',
    ...(minLength !== undefined ? { minLength } : {}),
    ...(maxLength !== undefined ? { maxLength } : {}),
  };
}

function enumSchema(schema: z.ZodEnum<[string, ...string[]]> | z.ZodNativeEnum<never>): JsonSchemaNode {
  const values = Object.values(
    (schema as unknown as { _def: { values?: string[] | Record<string, string> } })._def.values ?? {},
  );
  return { type: 'string', enum: [...new Set(values)] };
}

function toNode(input: AnyZod): JsonSchemaNode {
  const schema = unwrap(input);

  if (schema instanceof z.ZodObject) return objectSchema(schema);
  if (schema instanceof z.ZodArray) return arraySchema(schema);
  if (schema instanceof z.ZodString) return stringSchema(schema);
  if (schema instanceof z.ZodNumber) return { type: 'number' };
  if (schema instanceof z.ZodBoolean) return { type: 'boolean' };
  if (schema instanceof z.ZodEnum || schema instanceof z.ZodNativeEnum) {
    return enumSchema(schema as never);
  }
  if (schema instanceof z.ZodLiteral) {
    const value = schema.value;
    if (typeof value === 'string') return { type: 'string', enum: [value] };
    if (typeof value === 'number') return { type: 'number', enum: [value] };
    if (typeof value === 'boolean') return { type: 'boolean', enum: [value] };
    return { type: 'string', enum: [String(value)] };
  }
  if (schema instanceof z.ZodUnion) {
    return {
      anyOf: (schema._def.options as AnyZod[]).map((option) => toNode(option)),
    };
  }
  if (schema instanceof z.ZodRecord) {
    // The model's free-form values (component props) cannot be typed here, but
    // the grammar still has to know this node is an object. Zod validates the
    // actual values after parsing, and the contract layer repairs what is wrong.
    return { type: 'object', additionalProperties: true };
  }
  if (schema instanceof z.ZodAny || schema instanceof z.ZodUnknown) {
    return { type: 'string' };
  }
  if (schema instanceof z.ZodNull) return { type: 'null' };
  if (schema instanceof z.ZodVoid || schema instanceof z.ZodUndefined) return { type: 'null' };
  if (schema instanceof z.ZodDate) return { type: 'string' };

  // A shape the grammar cannot express is a bug in a stage schema, not a reason
  // to fall back to free text at runtime: fail loudly in tests.
  throw new Error(
    `Unsupported Zod node for grammar generation: ${schema?.constructor?.name ?? String(input)}`,
  );
}

/** Convert a Zod object schema into the JSON-schema subset llama.cpp compiles. */
export function zodToGbnfSchema(schema: AnyZod): GbnfJsonSchema {
  const node = toNode(schema);
  if (node['type'] !== 'object') {
    throw new Error('A stage output must be a JSON object; wrap the payload in one.');
  }
  return node as unknown as GbnfJsonSchema;
}
