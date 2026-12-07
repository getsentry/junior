// What the work after a Turn reads of that Turn: its Source, its Actors, and
// its messages with their provenance. It is read from main's Turn cursor, or
// from core's rows for a core Turn: work after a Turn, such as a plugin's
// turn-end task, can retry after a flip of the configured engine.
import type { Source } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import type { Actor } from "@/chat/actor";
import { loadTurnStart } from "@/chat/conversations/turn-lifecycle";
import type { ConversationMessageProvenance } from "@/chat/conversations/provenance";
import type { PiMessage } from "@/core/model/pi-messages";
import { getTurnRecord } from "@/chat/task-execution/checkpoint";
import { savedTurnMessages } from "@/chat/task-execution/turn-membership";
import { readCoreCompletedTurn } from "@/turn-steps/completed-turn";

// The ids that core's `randomUUID` gives Turns.
const CORE_TURN_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A completed Turn, as session tasks and Conversation metadata read it. */
export type CompletedTurn = {
  conversationId: string;
  turnId: string;
  completedAtMs: number;
  source: Source | undefined;
  /** The Actor that the Turn acted for. */
  actor: Actor | undefined;
  /** Every Actor that gave the Turn an instruction. */
  actors: Actor[];
  dispatchId: string | undefined;
  /** The Turn's messages, without system messages, oldest first. */
  messages: Array<{
    message: PiMessage;
    provenance: ConversationMessageProvenance;
  }>;
};

/** Read a completed Turn. Undefined when it is unknown or did not complete. */
export async function readCompletedTurn(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  conversationId: string,
  turnId: string,
): Promise<CompletedTurn | undefined> {
  // Main's Turn cursor. Delete this read when main's Turn engine goes.
  const record = await getTurnRecord(app, conversationId, turnId);
  if (!record) {
    // Main's cursor of an ended Turn expires after an hour, and its id is not
    // one of core's uuids, which Postgres rejects.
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
