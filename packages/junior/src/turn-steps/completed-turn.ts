import type { AppContext } from "@/app/context-types";
import type { CompletedTurn } from "@/threads/completed-turn";
import {
  threadMessageProvenanceSchema,
  instructionActors,
  type ThreadMessageProvenance,
} from "@/threads/provenance";
import { loadTurnAgentHistoryEntries } from "@/core/history/read";
import { findTurn } from "@/core/turn/state";
import { findTurnRequester, inputProvenance } from "./requester";

const CONTEXT: ThreadMessageProvenance = { authority: "context" };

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
    messages: history.flatMap(({ message, provenance }) =>
      message.role === "system"
        ? []
        : [
            {
              message,
              provenance: provenance
                ? threadMessageProvenanceSchema.parse(provenance)
                : CONTEXT,
            },
          ],
    ),
  };
}
