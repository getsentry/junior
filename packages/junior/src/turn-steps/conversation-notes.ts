// Conversation notes for a core Turn, by main's rule: the notes saved after
// the previous Turn started and before this Turn started, and a note for each
// Turn that failed in that window. Main finds the window through its
// `turn_started` and `turn_failed` events; a core Turn reads `junior_turns`.
import { and, desc, eq, gt, lt, ne, sql } from "drizzle-orm";
import {
  failedTurnNote,
  MAX_CONVERSATION_NOTES_PER_TURN,
} from "@/chat/conversations/notes";
import { eventFromRow } from "@/chat/conversations/sql/history";
import {
  conversationNoteEvent,
  JUNIOR_NATIVE_EVENT_NAMESPACE,
} from "@/chat/conversations/structured-events";
import type { EngineContext } from "@/core/engine-context";
import type { ClaimedTurn } from "@/core/turn/state";
import { juniorConversationEvents, juniorTurns } from "@/db/schema";

type Note = { atMs: number; text: string };

/**
 * Loads the note texts for a core Turn, oldest first, at most main's cap. A
 * retry of the Turn reads the same window, and only the Turn's first step
 * gets them, so each note is shown once. A Turn that is not the newest
 * started Turn of its Conversation gets no notes.
 */
export async function loadCoreTurnConversationNotes(
  { executor }: Pick<EngineContext, "executor">,
  turn: Pick<ClaimedTurn, "conversationId" | "turnId" | "stepSeq">,
): Promise<string[]> {
  if (turn.stepSeq > 0) {
    return [];
  }
  const db = executor.db();
  const [current] = await db
    .select({ startedAt: juniorTurns.startedAt })
    .from(juniorTurns)
    .where(eq(juniorTurns.id, turn.turnId));
  const startedAt = current?.startedAt;
  if (!startedAt) {
    return [];
  }
  // A `Date` drops the microseconds of `started_at`, so the Turn itself
  // could look newer than its own start.
  const startedTurns = (comparison: typeof gt) =>
    db
      .select({ startedAt: juniorTurns.startedAt })
      .from(juniorTurns)
      .where(
        and(
          eq(juniorTurns.conversationId, turn.conversationId),
          ne(juniorTurns.id, turn.turnId),
          comparison(juniorTurns.startedAt, startedAt),
        ),
      )
      .orderBy(desc(juniorTurns.startedAt))
      .limit(1);
  const [[newer], [previous]] = await Promise.all([
    startedTurns(gt),
    startedTurns(lt),
  ]);
  if (newer) {
    return [];
  }
  const after = previous?.startedAt ?? undefined;
  const [saved, failed] = await Promise.all([
    savedNotes({ executor }, turn.conversationId, after, startedAt),
    failedTurnNotes({ executor }, turn.conversationId, after, startedAt),
  ]);
  return [...saved, ...failed]
    .sort((left, right) => left.atMs - right.atMs)
    .slice(-MAX_CONVERSATION_NOTES_PER_TURN)
    .map(({ text }) => text);
}

async function savedNotes(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
  after: Date | undefined,
  before: Date,
): Promise<Note[]> {
  const rows = await executor
    .db()
    .select()
    .from(juniorConversationEvents)
    .where(
      and(
        eq(juniorConversationEvents.conversationId, conversationId),
        eq(juniorConversationEvents.type, "structured_event"),
        sql`${juniorConversationEvents.payload}->>'namespace' = ${JUNIOR_NATIVE_EVENT_NAMESPACE}`,
        sql`${juniorConversationEvents.payload}->>'name' = ${conversationNoteEvent.eventName}`,
        after ? gt(juniorConversationEvents.createdAt, after) : undefined,
        lt(juniorConversationEvents.createdAt, before),
      ),
    )
    .orderBy(desc(juniorConversationEvents.seq))
    .limit(MAX_CONVERSATION_NOTES_PER_TURN);
  return rows.flatMap((row) => {
    const { data, createdAtMs } = eventFromRow(row);
    if (
      data.type !== "structured_event" ||
      data.version !== conversationNoteEvent.version
    ) {
      return [];
    }
    const { text } = conversationNoteEvent.parse(data.content);
    return typeof text === "string" ? [{ atMs: createdAtMs, text }] : [];
  });
}

// A Turn's failure is in the window when the Turn ended in it, as main's
// `turn_failed` event is.
async function failedTurnNotes(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
  after: Date | undefined,
  before: Date,
): Promise<Note[]> {
  const rows = await executor
    .db()
    .select({
      endedAt: juniorTurns.endedAt,
      failureCode: juniorTurns.failureCode,
      failureEventId: juniorTurns.failureEventId,
    })
    .from(juniorTurns)
    .where(
      and(
        eq(juniorTurns.conversationId, conversationId),
        eq(juniorTurns.state, "failed"),
        after ? gt(juniorTurns.endedAt, after) : undefined,
        lt(juniorTurns.endedAt, before),
      ),
    )
    .orderBy(desc(juniorTurns.endedAt))
    .limit(MAX_CONVERSATION_NOTES_PER_TURN);
  return rows.map((row) => ({
    // The state check makes `ended_at` set.
    atMs: row.endedAt!.getTime(),
    // Main's `turn_failed` event has the same default.
    text: failedTurnNote(
      row.failureCode ?? "agent_run_failed",
      row.failureEventId ?? undefined,
    ),
  }));
}
