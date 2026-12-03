// A stop or the automated-Turn limit keeps a core Conversation's Events as
// Conversation notes, so the next Turn sees them under the note limits, as
// getsentry/junior#4554 does for main. Main still gives the next Turn every
// held input as Turn input, with no bound: an intended difference.
import { asc, inArray } from "drizzle-orm";
import { addConversationNote } from "@/chat/conversations/notes";
import { createSqlConversationEventStore } from "@/chat/conversations/sql/history";
import { juniorTurnInbox } from "@/db/schema";
import type { TurnSource } from "@/db/schema/turn-inbox";
import type { HostEngineContext } from "./engine-context";
import { turnInputPayloadSchema } from "./input-payload";
import { inputSource } from "./input-source";

/** What held the input: a stop, or the automated-Turn limit. */
export type HoldReason = "stop" | "limit";

// The rule goes first, so the note limit never cuts it.
const RULES: Record<HoldReason, string> = {
  stop: "This Conversation was stopped when this input arrived, so it started no Turn, and nobody was told. Use it as current state.",
  limit:
    "Automatic updates were paused at the automated-Turn limit when this input arrived, so it started no Turn, and nobody was told. Use it as current state.",
};

/**
 * Writes one Conversation note per held input, in sent order, keyed by its
 * input id, so a retry adds nothing. It writes on the caller's executor, so
 * the notes commit with the placement that drops the inputs.
 */
export async function writeHeldInputNotes(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  conversationId: string,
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
  const stores = { events: createSqlConversationEventStore(executor, state) };
  for (const row of rows) {
    // oxlint-disable-next-line no-await-in-loop -- Keep the sent order.
    await addConversationNote(
      { stores },
      {
        conversationId,
        createdAtMs: row.sentAt.getTime(),
        key: `held_input:${row.inputId}`,
        text: `${RULES[reason]} ${heldInputFacts(row)}`,
      },
    );
  }
}

// A Watch Event's facts, as a Quiet Event note writes them, or the input's
// own text when it has no Watch.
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
