// A completed core Turn as the work after a Turn reads it, from the rows that
// core already stores: the Turn, its inputs, and the history it wrote.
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

/** Read a core Turn. Undefined when it is unknown or did not complete. */
export async function readCoreCompletedTurn(
  app: Pick<AppContext, "config" | "sql">,
  turnId: string,
): Promise<CompletedTurn | undefined> {
  const ctx = { app, executor: app.sql };
  const turn = await findTurn(ctx, turnId);
  if (turn?.state !== "completed" || !turn.endedAt) {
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
