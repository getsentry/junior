import * as z from "zod";

const DEFAULT_FUNCTION_MAX_DURATION_SECONDS = 300;
export const MIN_AGENT_TURN_TIMEOUT_MS = 10 * 1000;
export const FUNCTION_TIMEOUT_BUFFER_SECONDS = 20;
const THREAD_WORK_SOFT_YIELD_BUFFER_SECONDS = 40;

export const functionMaxDurationSecondsSchema = z
  .number()
  .default(DEFAULT_FUNCTION_MAX_DURATION_SECONDS);

export function resolveMaxTurnTimeoutMs(
  functionMaxDurationSeconds: number,
): number {
  const budgetSeconds =
    functionMaxDurationSeconds - FUNCTION_TIMEOUT_BUFFER_SECONDS;
  return Math.max(MIN_AGENT_TURN_TIMEOUT_MS, budgetSeconds * 1000);
}

export function resolveThreadWorkSoftYieldAfterMs(
  functionMaxDurationSeconds: number,
): number {
  return Math.max(
    MIN_AGENT_TURN_TIMEOUT_MS,
    (functionMaxDurationSeconds - THREAD_WORK_SOFT_YIELD_BUFFER_SECONDS) * 1000,
  );
}
