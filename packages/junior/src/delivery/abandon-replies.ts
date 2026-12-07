// The replies of a Turn whose end work gave up. The next Turn starts right
// after, so a reply sent later would land after that Turn's input.
import { and, asc, eq, inArray } from "drizzle-orm";
import { destinationSchema } from "@sentry/junior-plugin-api";
import { replyText } from "@/core/turn/replies";
import {
  compat__failureNoticeText,
  compat__writeReplySettled,
} from "@/delivery/compat__turn-ended";
import { recordReplyFailed } from "@/delivery/reply-failed";
import { deliveryStreamLockKey } from "@/delivery/retry";
import { juniorConversationEvents, juniorTurnOutbox } from "@/db/schema";
import { runAnswerReplyText } from "@/turn-steps/run-answer";
import type { HostEngineContext } from "@/turn-steps/engine-context";

const ABANDONED_ERROR = "The Turn's end work gave up";

/**
 * Fails the Turn's pending replies, recorded as refused with no notice so
 * later prompts leave them out. Call it on the end work's last try, before
 * main's end and the wake. It waits for each stream's sender lock, so a send
 * in flight finishes first.
 */
export async function abandonPendingReplies(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  turn: { conversationId: string; turnId: string },
  botName: string,
): Promise<void> {
  const streams = await executor
    .db()
    .selectDistinct({
      destinationKey: juniorTurnOutbox.destinationKey,
    })
    .from(juniorTurnOutbox)
    .where(pendingRows(turn))
    .orderBy(asc(juniorTurnOutbox.destinationKey));
  for (const { destinationKey } of streams) {
    const stream = { conversationId: turn.conversationId, destinationKey };
    // oxlint-disable-next-line no-await-in-loop -- One stream lock at a time.
    await executor.withLock(deliveryStreamLockKey(stream), () =>
      abandonStream({ executor, state }, turn, destinationKey, botName),
    );
  }
}

function pendingRows(turn: { turnId: string }, destinationKey?: string) {
  return and(
    eq(juniorTurnOutbox.turnId, turn.turnId),
    eq(juniorTurnOutbox.state, "pending"),
    destinationKey === undefined
      ? undefined
      : eq(juniorTurnOutbox.destinationKey, destinationKey),
  );
}

// Rows to another Conversation or a Watch are written in one transaction
// and never sent late, so only a provider's rows are failed.
async function abandonStream(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  turn: { conversationId: string; turnId: string },
  destinationKey: string,
  botName: string,
): Promise<void> {
  const db = executor.db();
  const rows = (
    await db
      .select({
        id: juniorTurnOutbox.id,
        eventSeq: juniorTurnOutbox.eventSeq,
        destination: juniorTurnOutbox.destination,
      })
      .from(juniorTurnOutbox)
      .where(pendingRows(turn, destinationKey))
      // Settled replies append their messages in this order.
      .orderBy(asc(juniorTurnOutbox.eventSeq))
  ).filter((row) => destinationSchema.safeParse(row.destination).success);
  if (rows.length === 0) return;
  const now = new Date();
  await db
    .update(juniorTurnOutbox)
    .set({
      state: "failed",
      error: ABANDONED_ERROR,
      nextAttemptAt: null,
      updatedAt: now,
    })
    .where(
      inArray(
        juniorTurnOutbox.id,
        rows.map((row) => row.id),
      ),
    );
  const events = await db
    .select()
    .from(juniorConversationEvents)
    .where(
      and(
        eq(juniorConversationEvents.conversationId, turn.conversationId),
        inArray(
          juniorConversationEvents.seq,
          rows.map((row) => row.eventSeq),
        ),
      ),
    );
  for (const row of rows) {
    const event = events.find((each) => each.seq === row.eventSeq);
    const text =
      event && !compat__failureNoticeText(event)
        ? (replyText(event) ?? runAnswerReplyText(event))
        : undefined;
    // A notice, or a refusal's notice, records nothing.
    if (text === undefined) continue;
    // oxlint-disable-next-line no-await-in-loop -- Few rows, in seq order.
    await recordReplyFailed(
      { executor, state },
      {
        ...turn,
        rowId: row.id,
        failure: { replyEventSeq: row.eventSeq, notify: false },
      },
    );
    // Compat: main's message for a reply that another Destination took.
    // oxlint-disable-next-line no-await-in-loop -- After the row's update.
    await compat__writeReplySettled(
      { executor, state },
      {
        botName,
        ...turn,
        eventSeq: row.eventSeq,
        text,
        createdAtMs: now.getTime(),
      },
    );
  }
}
