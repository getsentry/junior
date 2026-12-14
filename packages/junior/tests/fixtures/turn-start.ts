import { type AppContext } from "@/app/context";
import { createTurnLifecycle } from "@/threads/turn-lifecycle";

export async function recordTurnStart(
  app: AppContext,
  conversationId: string,
  turnId: string,
): Promise<void> {
  await createTurnLifecycle(app).start({
    conversationId,
    createdAtMs: 0,
    inputMessageIds: [`${turnId}:input`],
    surface: "internal",
    turnId,
  });
}

async function recordTurnEnd(
  app: AppContext,
  conversationId: string,
  turnId: string,
  data:
    | { type: "turn_completed"; outcome: "no_reply" }
    | { type: "turn_failed"; failureCode: "model_execution_failed" },
): Promise<void> {
  await app.stores.events.append(conversationId, [
    {
      createdAtMs: 0,
      data: { ...data, turnId },
      idempotencyKey: `turn:${turnId}:terminal`,
    },
  ]);
}

export async function recordTurnCompletion(
  app: AppContext,
  conversationId: string,
  turnId: string,
): Promise<void> {
  await recordTurnEnd(app, conversationId, turnId, {
    type: "turn_completed",
    outcome: "no_reply",
  });
}

export async function recordTurnFailure(
  app: AppContext,
  conversationId: string,
  turnId: string,
): Promise<void> {
  await recordTurnEnd(app, conversationId, turnId, {
    type: "turn_failed",
    failureCode: "model_execution_failed",
  });
}
