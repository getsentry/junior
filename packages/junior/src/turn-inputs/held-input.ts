import { asc, inArray } from "drizzle-orm";
import { createSqlThreadEventStore } from "@/threads/sql/history";
import { heldInputMessageMeta } from "@/threads/held-input";
import { isPersonInput } from "@/threads/kind-behavior";
import { juniorTurnInbox } from "@/db/schema";
import type { HostEngineContext } from "@/turn-records/scheduling";
import type { HoldReason } from "@/turn-inputs/held-input-notes";
import { inputMessageEvent } from "@/turn-records/input-message";

export async function writeHeldInputs(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  threadId: string,
  { inputIds, reason }: { inputIds: readonly string[]; reason: HoldReason },
): Promise<void> {
  if (inputIds.length === 0) {
    return;
  }
  const rows = await executor
    .db()
    .select({
      inputId: juniorTurnInbox.id,
      actorIdentityId: juniorTurnInbox.actorIdentityId,
      payload: juniorTurnInbox.payload,
      sentAt: juniorTurnInbox.sentAt,
      source: juniorTurnInbox.source,
    })
    .from(juniorTurnInbox)
    .where(inArray(juniorTurnInbox.id, [...inputIds]))
    .orderBy(
      asc(juniorTurnInbox.sentAt),
      asc(juniorTurnInbox.createdAt),
      asc(juniorTurnInbox.idempotencyKey),
    );
  await createSqlThreadEventStore(executor, state).append(
    threadId,
    rows.map((row) => {
      const event = inputMessageEvent(row);
      return {
        ...event,
        data: {
          ...event.data,
          meta: heldInputMessageMeta(event.data.meta, {
            reason,
            fromPerson: isPersonInput(row.source.kind),
          }),
        },
      };
    }),
  );
}
