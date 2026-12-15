import { type AppContext } from "@/app/context";
import { createTurnLifecycle } from "@/threads/turn-lifecycle";

export async function recordTurnStart(
  app: AppContext,
  threadId: string,
  turnId: string,
): Promise<void> {
  await createTurnLifecycle(app).start({
    conversationId: threadId,
    createdAtMs: 0,
    inputMessageIds: [`${turnId}:input`],
    surface: "internal",
    turnId,
  });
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
