import { config } from '../../config.js';
import { llmService } from '../../services/llm.service.js';
import { parseLooseJson } from '../../services/json.repair.js';
import {
  StageError,
  isTransient,
  type StageAttemptRecord,
  type StageFailureKind,
  type StageRun,
  type StageSpec,
} from '../stages/stage.types.js';
import {
  logStageDone,
  logStageFailed,
  logStageRepair,
  logStageStart,
} from '../stages/stage.logger.js';

/** Backoff between transient failures only (ms). The first retry is immediate. */
const BACKOFF_MS = [0, 500, 1_500];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Classify an exception thrown by the model client. */
export function classifyLlmFailure(err: unknown): StageFailureKind {
  const message = err instanceof Error ? err.message : String(err);
  if (/timed out|abort/i.test(message)) return 'timeout';
  if (/no visible text|empty/i.test(message)) return 'empty';
  return 'llm';
}

function describeIssues(issues: Array<{ path: Array<string | number>; message: string }>): string[] {
  return issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`);
}

/**
 * Run one stage: prompt, parse, validate, repair.
 *
 * Retries exist at the attempt level, not around the whole storyboard. A reply
 * that parsed but did not validate goes back to the model with the concrete
 * schema errors (a repair prompt), while a timeout or a dead inference call is
 * retried with backoff. Nothing about the previous stage is regenerated.
 */
export async function runStage<T>(spec: StageSpec<T>): Promise<StageRun<T>> {
  const attempts: StageAttemptRecord[] = [];
  let repairNote: string | null = null;
  let lastKind: StageFailureKind = 'llm';
  let lastIssues: string[] = [];

  for (let attempt = 1; attempt <= spec.attempts; attempt++) {
    if (spec.isCancelled?.()) {
      throw new StageError({
        stage: spec.stage,
        kind: 'cancelled',
        message: `Stage ${spec.stage} cancelled before attempt ${attempt}`,
        sceneId: spec.sceneId,
        attempts: attempt - 1,
      });
    }

    const prompt = spec.buildPrompt(attempt, repairNote);
    logStageStart(spec.stage, attempt, spec.attempts, prompt.user.length, spec.sceneId);

    const record: StageAttemptRecord = {
      attempt,
      ...(spec.sceneId ? { sceneId: spec.sceneId } : {}),
      promptChars: prompt.user.length,
      responseChars: 0,
      durationMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      stopReason: 'n/a',
      outcome: 'ok',
    };

    let reply: string;
    try {
      const result = await llmService.chatWithMeta(
        [
          { role: 'system', content: prompt.system },
          { role: 'user', content: prompt.user },
        ],
        {
          temperature: spec.temperature,
          num_predict: spec.maxTokens,
          ...(spec.timeoutMs !== undefined ? { timeoutMs: spec.timeoutMs } : {}),
          // The grammar is the guarantee; the prompt asks for JSON as well so the
          // 'prompt' fallback mode still behaves sensibly.
          ...(config.storyboard.structuredOutput === 'grammar'
            ? { jsonSchema: spec.jsonSchema }
            : {}),
        },
      );
      reply = result.text;
      record.durationMs = result.durationMs;
      record.inputTokens = result.inputTokens;
      record.outputTokens = result.outputTokens;
      record.stopReason = result.stopReason;
      record.responseChars = reply.length;
    } catch (err) {
      const kind = classifyLlmFailure(err);
      record.outcome = kind === 'timeout' ? 'timeout' : kind === 'empty' ? 'empty' : 'llm';
      record.issues = [err instanceof Error ? err.message : String(err)];
      attempts.push(record);
      lastKind = kind;
      lastIssues = record.issues;
      logStageRepair(spec.stage, attempt, `${kind}: ${record.issues[0]}`, spec.sceneId);
      if (isTransient(kind) && attempt < spec.attempts) {
        await sleep(BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)] ?? 0);
        continue;
      }
      break;
    }

    // A reply that ran out of tokens is truncated JSON; a repair prompt cannot
    // fix a budget, so this is logged as its own failure kind.
    if (record.stopReason === 'maxTokens') {
      record.outcome = 'truncated';
      record.issues = [`reply stopped at the ${spec.maxTokens}-token budget`];
      attempts.push(record);
      lastKind = 'truncated';
      lastIssues = record.issues;
      logStageRepair(spec.stage, attempt, 'reply was truncated', spec.sceneId);
      repairNote = 'The previous reply was cut off. Return the complete JSON object, no prose.';
      continue;
    }

    let parsed: unknown;
    try {
      parsed = parseLooseJson(reply);
    } catch (err) {
      record.outcome = 'invalid-json';
      record.issues = [err instanceof Error ? err.message : String(err)];
      record.response = reply;
      attempts.push(record);
      lastKind = 'invalid-json';
      lastIssues = record.issues;
      logStageRepair(spec.stage, attempt, 'reply was not JSON', spec.sceneId);
      repairNote =
        'The previous reply was not valid JSON. Return only one JSON object, no markdown, no commentary.';
      continue;
    }

    const parsedResult = spec.schema.safeParse(parsed);
    if (parsedResult.success) {
      record.outcome = 'ok';
      attempts.push(record);
      logStageDone(spec.stage, record);
      return { value: parsedResult.data, attempts, repaired: false };
    }

    const issues = describeIssues(parsedResult.error.issues);
    const repaired = spec.repair?.(parsed, issues);
    if (repaired) {
      const recheck = spec.schema.safeParse(repaired.value);
      if (recheck.success) {
        record.outcome = 'repaired';
        record.issues = issues;
        attempts.push(record);
        logStageDone(spec.stage, record, repaired.note);
        return { value: recheck.data, attempts, repaired: true };
      }
    }

    record.outcome = 'schema';
    record.issues = issues;
    record.response = reply;
    attempts.push(record);
    lastKind = 'schema';
    lastIssues = issues;
    logStageRepair(spec.stage, attempt, issues.slice(0, 2).join('; '), spec.sceneId);
    repairNote = [
      'The previous reply did not match the required schema.',
      `Problems: ${issues.slice(0, 6).join('; ')}.`,
      'Return the corrected JSON object only.',
    ].join('\n');
  }

  logStageFailed(spec.stage, attempts.length, lastKind, lastIssues, spec.sceneId);
  throw new StageError({
    stage: spec.stage,
    kind: lastKind,
    message: `Stage ${spec.stage} failed after ${attempts.length} attempt(s): ${lastIssues.slice(0, 3).join('; ')}`,
    sceneId: spec.sceneId,
    issues: lastIssues,
    attempts: attempts.length,
  });
}
