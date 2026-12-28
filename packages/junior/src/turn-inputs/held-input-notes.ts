import { asc, inArray } from "drizzle-orm";
import { addThreadNote } from "@/threads/notes";
import { createSqlThreadEventStore } from "@/threads/sql/history";
import { juniorTurnInbox } from "@/db/schema";
import type { TurnSource } from "@/db/schema/turn-inbox";
import type { HostEngineContext } from "@/turn-records/scheduling";
import { turnInputPayloadSchema } from "@/turn-records/input-payload";
import { inputSource } from "@/turn-records/input-source";

export type HoldReason = "stop" | "limit";

const RULES: Record<HoldReason, string> = {
  stop: "This Thread was stopped when this input arrived, so it started no Turn, and nobody was told. Use it as current state.",
  limit:
    "Automatic updates were paused at the automated-Turn limit when this input arrived, so it started no Turn, and nobody was told. Use it as current state.",
};

export async function writeHeldInputNotes(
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
      payload: juniorTurnInbox.payload,
      sentAt: juniorTurnInbox.sentAt,
      source: juniorTurnInbox.source,
    })
    .from(juniorTurnInbox)
    .where(inArray(juniorTurnInbox.id, [...inputIds]))
    .orderBy(asc(juniorTurnInbox.sentAt), asc(juniorTurnInbox.createdAt));
  const stores = { events: createSqlThreadEventStore(executor, state) };
  for (const row of rows) {
    // oxlint-disable-next-line no-await-in-loop -- Keep the sent order.
    await addThreadNote(
      { stores },
      {
        threadId,
        createdAtMs: row.sentAt.getTime(),
        key: `held_input:${row.inputId}`,
        text: `${RULES[reason]} ${heldInputFacts(row)}`,
      },
    );
  }
}

function heldInputFacts(row: { payload: unknown; source: TurnSource }): string {
  const { text, watch } = turnInputPayloadSchema.parse(row.payload);
  const source = inputSource(row.source);
  if (!watch || source.kind !== "event") {
    return text;
  }
  const { about, instructions, trustedSummary } = watch.task;
  const label = [about, source.eventType].filter(Boolean).join(", ");
  return `${label}: ${[trustedSummary, instructions].filter(Boolean).join(" ")}`;
}
