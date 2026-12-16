import { and, eq, isNull } from "drizzle-orm";
import type { EngineContext } from "@/core/engine-context";
import type { TurnInputRecord } from "@/core/turn/inbox";
import { juniorTurnInbox } from "@/db/schema";
import { isPersonInput } from "@/threads/kind-behavior";

export function newSteeringInputCheck(
  { executor }: Pick<EngineContext, "executor">,
  turnId: string,
  knownInputs: readonly TurnInputRecord[],
): () => Promise<boolean> {
  const known = new Set(knownInputs.map((input) => input.inputId));
  return async () => {
    const rows = await executor
      .db()
      .select({ inputId: juniorTurnInbox.id, source: juniorTurnInbox.source })
      .from(juniorTurnInbox)
      .where(
        and(
          eq(juniorTurnInbox.turnId, turnId),
          isNull(juniorTurnInbox.droppedAt),
        ),
      );
    return rows.some(
      (row) => !known.has(row.inputId) && isPersonInput(row.source.kind),
    );
  };
}
