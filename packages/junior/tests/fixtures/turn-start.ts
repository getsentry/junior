import { type AppContext } from "@/app/context";
import { setThreadStatus } from "@/threads/sql/stored-status";
import { turnStartedKey } from "@/core/turn/started";

export async function recordTurnStart(
  app: AppContext,
  threadId: string,
  turnId: string,
): Promise<void> {
  await app.stores.events.append(threadId, [
    {
      idempotencyKey: turnStartedKey(turnId),
      createdAtMs: 0,
      data: {
        type: "turn_started",
        turnId,
        inputMessageIds: [`${turnId}:input`],
        surface: "internal",
      },
    },
  ]);
  await setThreadStatus(app.sql.db(), [threadId], { status: "working" });
}

async function recordTurnEnd(
  app: AppContext,
  threadId: string,
  turnId: string,
  data:
    | { type: "turn_completed"; outcome: "no_reply" }
    | { type: "turn_failed"; failureCode: "model_execution_failed" },
): Promise<void> {
  await app.stores.events.append(threadId, [
    {
      createdAtMs: 0,
      data: { ...data, turnId },
      idempotencyKey: `turn:${turnId}:terminal`,
    },
  ]);
  await setThreadStatus(app.sql.db(), [threadId], {
    status: data.type === "turn_failed" ? "failed" : "done",
  });
}

export async function recordTurnCompletion(
  app: AppContext,
  threadId: string,
  turnId: string,
): Promise<void> {
  await recordTurnEnd(app, threadId, turnId, {
    type: "turn_completed",
    outcome: "no_reply",
  });
}

export async function recordTurnFailure(
  app: AppContext,
  threadId: string,
  turnId: string,
): Promise<void> {
  await recordTurnEnd(app, threadId, turnId, {
    type: "turn_failed",
    failureCode: "model_execution_failed",
  });
}
