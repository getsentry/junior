import type { BaseContext } from "@/base-context";
import type { Source } from "@sentry/junior-plugin-api";
import type { Actor } from "@/chat/actor";
import type { PiMessage } from "@/core/model/pi-messages";
import {
  threadMessageProvenanceSchema,
  instructionActors,
  type ThreadMessageProvenance,
} from "@/chat/provenance";
import { loadTurnAgentHistoryEntries } from "@/core/history/read";
import { findTurn } from "@/core/turn/state";
import { findTurnRequester, inputProvenance } from "@/turn-records/requester";

const CONTEXT: ThreadMessageProvenance = { authority: "context" };

const CORE_TURN_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type CompletedTurn = {
  threadId: string;
  turnId: string;
  completedAtMs: number;
  source: Source | undefined;
  actor: Actor | undefined;
  actors: Actor[];
  messages: Array<{
    message: PiMessage;
    provenance: ThreadMessageProvenance;
  }>;
};

export async function readCompletedTurn(
  app: Pick<BaseContext, "config" | "sql">,
  turnId: string,
): Promise<CompletedTurn | undefined> {
  if (!CORE_TURN_ID.test(turnId)) return undefined;
  const ctx = { app, executor: app.sql };
  const turn = await findTurn(ctx, turnId);
  if (turn?.state !== "completed" || !turn.endedAt) {
    return undefined;
  }
  const { inputs, requester } = await findTurnRequester(ctx, turn);
  const history = await loadTurnAgentHistoryEntries(ctx, turnId);
  return {
    threadId: turn.threadId,
    turnId,
    completedAtMs: turn.endedAt.getTime(),
    source: requester.source,
    actor: requester.payload.actor,
    actors: instructionActors(inputs.map(inputProvenance)),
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
