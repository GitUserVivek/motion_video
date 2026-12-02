import type { GbnfJsonSchema } from 'node-llama-cpp';
import type { ZodType } from 'zod';

/** The five generation stages. The names are used in logs and artifact files. */
export type StageName =
  | 'content-understanding'
  | 'scene-planning'
  | 'visual-direction'
  | 'component-generation'
  | 'animation-planning';

/** Short label for logs: `[STAGE-1]`, `[STAGE-3]`, … */
export const STAGE_LABEL: Record<StageName, string> = {
  'content-understanding': 'STAGE-1',
  'scene-planning': 'STAGE-2',
  'visual-direction': 'STAGE-3',
  'component-generation': 'STAGE-4',
  'animation-planning': 'STAGE-5',
};

/**
 * Why an attempt failed.
 *
 * Only `timeout` and `llm` are worth an identical retry with backoff: the rest
 * are deterministic properties of the reply, so they go through the stage's
 * repair path (a prompt that names the schema error) instead of a blind repeat.
 */
export type StageFailureKind =
  | 'invalid-json'
  | 'schema'
  | 'truncated'
  | 'timeout'
  | 'empty'
  | 'cancelled'
  | 'llm';

export function isTransient(kind: StageFailureKind): boolean {
  return kind === 'timeout' || kind === 'llm';
}

/** A stage failed after every attempt; `kind` decides whether a caller may retry. */
export class StageError extends Error {
  readonly stage: StageName;
  readonly kind: StageFailureKind;
  readonly sceneId?: string;
  readonly issues: string[];
  readonly attempts: number;

  constructor(input: {
    stage: StageName;
    kind: StageFailureKind;
    message: string;
    sceneId?: string;
    issues?: string[];
    attempts: number;
  }) {
    super(input.message);
    this.name = 'StageError';
    this.stage = input.stage;
    this.kind = input.kind;
    this.sceneId = input.sceneId;
    this.issues = input.issues ?? [];
    this.attempts = input.attempts;
  }
}

export interface StagePrompt {
  system: string;
  user: string;
}

/** One model reply and what it cost, kept for the stage report artifact. */
export interface StageAttemptRecord {
  attempt: number;
  sceneId?: string;
  promptChars: number;
  responseChars: number;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  stopReason: string;
  outcome: 'ok' | 'repaired' | 'invalid-json' | 'schema' | 'truncated' | 'timeout' | 'empty' | 'llm';
  issues?: string[];
  response?: string;
}

export interface StageRun<T> {
  value: T;
  attempts: StageAttemptRecord[];
  repaired: boolean;
}

export interface StageSpec<T> {
  stage: StageName;
  jobId: string;
  /** Scene this call belongs to, for per-scene stages. */
  sceneId?: string;
  /** Attempts including the first one. */
  attempts: number;
  temperature: number;
  maxTokens: number;
  timeoutMs?: number;
  /** JSON schema the engine compiles into a grammar (`structuredOutput: prompt` skips it). */
  jsonSchema: GbnfJsonSchema;
  /** Runtime validation of the parsed reply. */
  schema: ZodType<T>;
  /** Prompt for this attempt; `repair` is the previous schema error, if any. */
  buildPrompt: (attempt: number, repair: string | null) => StagePrompt;
  /** Stop the stage between attempts (job cancelled). */
  isCancelled?: () => boolean;
  /**
   * Deterministic repair of a reply that parsed but did not validate. Returning
   * a value ends the stage; returning null sends the issues back to the model.
   */
  repair?: (parsed: unknown, issues: string[]) => { value: T; note: string } | null;
}
