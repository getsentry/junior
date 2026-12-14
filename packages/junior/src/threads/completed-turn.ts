import type { Source } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import type { Actor } from "@/chat/actor";
import { loadTurnStart } from "@/threads/turn-lifecycle";
import type { ThreadMessageProvenance } from "@/threads/provenance";
import type { PiMessage } from "@/core/model/pi-messages";
import { getTurnRecord } from "@/chat/task-execution/checkpoint";
import { savedTurnMessages } from "@/chat/task-execution/turn-membership";
import { readCoreCompletedTurn } from "@/turn-steps/completed-turn";

const CORE_TURN_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type CompletedTurn = {
  conversationId: string;
  turnId: string;
  completedAtMs: number;
  source: Source | undefined;
  actor: Actor | undefined;
  actors: Actor[];
  dispatchId: string | undefined;
  messages: Array<{
    message: PiMessage;
    provenance: ThreadMessageProvenance;
  }>;
};

export async function readCompletedTurn(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  conversationId: string,
  turnId: string,
): Promise<CompletedTurn | undefined> {
  const record = await getTurnRecord(app, conversationId, turnId);
  if (!record) {
    return CORE_TURN_ID.test(turnId)
      ? await readCoreCompletedTurn(app, turnId)
      : undefined;
  }
  if (record.state !== "completed") {
    return undefined;
  }
  return {
    conversationId: record.conversationId,
    turnId: record.turnId,
    completedAtMs: record.updatedAtMs,
    source: record.source,
    actor: record.actor,
    actors: record.actors,
    dispatchId: record.dispatchId,
    messages: savedTurnMessages(
      record,
      await loadTurnStart(app, conversationId, turnId),
    ),
  };
}
