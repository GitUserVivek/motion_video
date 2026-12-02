import { logInfo, logStep, logSuccess, logWarn } from '../../logger.js';
import { STAGE_LABEL, type StageAttemptRecord, type StageName } from './stage.types.js';

/**
 * Stage-level logging.
 *
 * Every line is prefixed `[STAGE-n]` so a long job log can be filtered down to
 * the pipeline, and each line says which stage, which scene (when there is one)
 * and which attempt it belongs to. Nothing here logs prompts or model output:
 * those go to the job's artifact files, which is where the existing storyboard
 * log already puts them.
 */

function sceneSuffix(sceneId?: string): string {
  return sceneId ? ` (${sceneId})` : '';
}

export function logStageStart(
  stage: StageName,
  attempt: number,
  attempts: number,
  promptChars: number,
  sceneId?: string,
): void {
  logStep(
    STAGE_LABEL[stage],
    `attempt ${attempt}/${attempts}${sceneSuffix(sceneId)} — ${promptChars} prompt chars`,
    '🧩',
  );
}

export function logStageRepair(
  stage: StageName,
  attempt: number,
  issue: string,
  sceneId?: string,
): void {
  logWarn(
    STAGE_LABEL[stage],
    `attempt ${attempt}${sceneSuffix(sceneId)} needs repair: ${issue}`,
  );
}

export function logStageDone(
  stage: StageName,
  record: StageAttemptRecord,
  note?: string,
): void {
  const detail = [
    `${record.durationMs}ms`,
    `${record.inputTokens}→${record.outputTokens} tokens`,
    record.stopReason,
    note,
  ].filter(Boolean).join(', ');
  logSuccess(STAGE_LABEL[stage], `done${sceneSuffix(record.sceneId)} — ${detail}`);
}

export function logStageFailed(
  stage: StageName,
  attempts: number,
  kind: string,
  issues: string[],
  sceneId?: string,
): void {
  logWarn(
    STAGE_LABEL[stage],
    `failed after ${attempts} attempt(s)${sceneSuffix(sceneId)} [${kind}]` +
      (issues.length > 0 ? ` — ${issues.slice(0, 2).join('; ')}` : ''),
  );
}

export function logStageNote(message: string): void {
  logInfo('STAGE', message);
}
