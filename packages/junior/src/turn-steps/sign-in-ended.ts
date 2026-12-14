import {
  deleteWebAuthorization,
  getWebAuthorization,
} from "@/threads/web-authorization";
import { createSqlThreadEventStore } from "@/threads/sql/history";
import { setThreadStatus } from "@/threads/sql/stored-status";
import { mapBounded } from "@/fan-out";
import type { TurnEndedMessage } from "@/core/turn/ended";
import { findTurn } from "@/core/turn/state";
import type { HostEngineContext } from "./engine-context";

export async function endOpenSignIns(
  ctx: Pick<HostEngineContext, "executor" | "state">,
  { conversationId, turnId }: TurnEndedMessage,
): Promise<void> {
  const turn = await findTurn(ctx, turnId);
  if (!turn) return;
  const users = await openRequestUsers(ctx, conversationId, turnId);
  if (users.size === 0) return;
  await mapBounded([...users], (actorId) =>
    closeWebPrompt(ctx, { actorId, conversationId, turnId }),
  );
  if (turn.state === "cancelled") {
    await setThreadStatus(ctx.executor.db(), [conversationId], {
      status: "idle",
      replaces: "needs_input",
      endedTurnId: turnId,
    });
  }
}

async function openRequestUsers(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  conversationId: string,
  turnId: string,
): Promise<Set<string>> {
  const store = createSqlThreadEventStore(executor, state);
  const [requested, completed] = await Promise.all([
    store.loadEventsOfType(conversationId, "authorization_requested"),
    store.loadEventsOfType(conversationId, "authorization_completed"),
  ]);
  const completedAt = new Map<string, number>();
  for (const { data, seq } of completed) {
    if (data.type === "authorization_completed") {
      completedAt.set(data.authorizationId, seq);
    }
  }
  const users = new Set<string>();
  for (const { data, seq } of requested) {
    if (
      data.type === "authorization_requested" &&
      data.turnId === turnId &&
      (completedAt.get(data.authorizationId) ?? -1) < seq
    ) {
      users.add(data.actorId);
    }
  }
  return users;
}

async function closeWebPrompt(
  ctx: Pick<HostEngineContext, "state">,
  args: {
    actorId: string;
    conversationId: string;
    turnId: string;
  },
): Promise<void> {
  const prompt = await getWebAuthorization(ctx, args);
  if (!prompt) return;
  if (prompt.turnId && prompt.turnId !== args.turnId) return;
  await deleteWebAuthorization(ctx, args);
}
