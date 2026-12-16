import { AsyncLocalStorage } from "node:async_hooks";
import { FUNCTION_TIMEOUT_BUFFER_SECONDS } from "@/config/function-duration";
import type { AppContext } from "@/app/context-types";

export interface TurnRequestDeadline {
  deadlineAtMs: number;
  startedAtMs: number;
}

const requestDeadlineStorage = new AsyncLocalStorage<TurnRequestDeadline>();

function createTurnRequestDeadline(
  app: Pick<AppContext, "config">,
  startedAtMs: number,
): TurnRequestDeadline {
  const requestBudgetMs = Math.max(
    1,
    app.config.functionMaxDurationSeconds * 1000 -
      FUNCTION_TIMEOUT_BUFFER_SECONDS * 1000,
  );
  return {
    startedAtMs,
    deadlineAtMs: startedAtMs + requestBudgetMs,
  };
}

export function getTurnRequestDeadline(): TurnRequestDeadline | undefined {
  return requestDeadlineStorage.getStore();
}

export function runWithTurnRequestDeadline<T>(
  app: Pick<AppContext, "config">,
  callback: () => T,
  startedAtMs = Date.now(),
): T {
  const existingDeadline = requestDeadlineStorage.getStore();
  if (existingDeadline) {
    return callback();
  }

  return runWithNewTurnRequestDeadline(app, callback, startedAtMs);
}

export function runWithNewTurnRequestDeadline<T>(
  app: Pick<AppContext, "config">,
  callback: () => T,
  startedAtMs = Date.now(),
): T {
  return requestDeadlineStorage.run(
    createTurnRequestDeadline(app, startedAtMs),
    callback,
  );
}
