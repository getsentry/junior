// A completed core Turn as the work after a Turn reads it, from the rows that
// core already stores: the Turn, its inputs, and the history it wrote.
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import type { CompletedTurn } from "@/chat/conversations/completed-turn";
import {
  conversationMessageProvenanceSchema,
  instructionActors,
  type ConversationMessageProvenance,
} from "@/chat/conversations/provenance";
import { loadTurnAgentHistoryEntries } from "@/core/history/read";
import { findTurn } from "@/core/turn/state";
import { findTurnRequester, inputProvenance } from "./requester";

const CONTEXT: ConversationMessageProvenance = { authority: "context" };

/**
 * Read a core Turn once it completed. Undefined when it did not complete, and
 * `not_core` when core has no such Turn.
 */
export async function readCoreCompletedTurn(
  app: Pick<AppContext, "config" | "sql">,
  turnId: string,
): Promise<CompletedTurn | undefined | "not_core"> {
  // Core's Turn ids are UUIDs. Main's are not, and the id column rejects them.
  if (!z.uuid().safeParse(turnId).success) {
    return "not_core";
  }
  const ctx = { app, executor: app.sql };
  const turn = await findTurn(ctx, turnId);
  if (!turn) {
    return "not_core";
  }
  if (turn.state !== "completed" || !turn.endedAt) {
    return undefined;
  }
  const { inputs, requester } = await findTurnRequester(ctx, turn);
  const history = await loadTurnAgentHistoryEntries(ctx, turnId);
  return {
    conversationId: turn.conversationId,
    turnId,
    completedAtMs: turn.endedAt.getTime(),
    source: requester.source,
    actor: requester.payload.actor,
    actors: instructionActors(inputs.map(inputProvenance)),
    dispatchId: undefined,
    // As main's Turn messages, system messages are host state.
    messages: history.flatMap(({ message, provenance }) =>
      message.role === "system"
        ? []
        : [
            {
              message,
              provenance: provenance
                ? conversationMessageProvenanceSchema.parse(provenance)
                : CONTEXT,
            },
          ],
    ),
  };
}
