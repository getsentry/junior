// Delivery of a Turn's replies to the Destination of its inputs. Core writes
// an outbox row for each reply (`recordReplies`) and says when the Turn ended
// (`publishTurnEnded`). This sends the Conversation's pending rows of ended
// Turns in event order under a lock on the Conversation. Each send commits
// its own row, so a crash sends at most that one reply again.
import { and, asc, eq, sql } from "drizzle-orm";
import * as z from "zod";
import { destinationSchema, type Destination } from "@sentry/junior-plugin-api";
import { isConversationDeliveryPaused } from "@/chat/conversations/delivery-pause";
import { logException } from "@/chat/logging";
import type { EngineContext } from "@/core/engine-context";
import { publishTurnEnded, type TurnEndedMessage } from "@/core/turn/ended";
import { findTurnSource } from "@/core/turn/inbox";
import { replyText } from "@/core/turn/replies";
import { recordDispatchResultMessage } from "@/turn-steps/dispatch-end";
import { runAnswerReplyText } from "@/turn-steps/run-answer";
import {
  compat__failureNoticeText,
  compat__writeReplyDelivered,
} from "@/delivery/compat__turn-ended";
import {
  juniorConversationEvents,
  juniorTurnOutbox,
  juniorTurns,
} from "@/db/schema";

/** Sends a Turn's replies to their Destinations, one at a time. */
export type Delivery = {
  /**
   * Sends one reply to its Destination. It throws `DeliveryRetryableError`
   * when a later try can work, and any other error when it cannot.
   */
  send: (reply: {
    conversationId: string;
    destination: Destination;
    text: string;
  }) => Promise<{
    providerMessageId?: string;
    /** The provider thread that the reply started, such as a Slack thread. */
    providerConversationId?: string;
  }>;
};

/**
 * A send that failed but can work on a later try. The sender sets
 * `retryAfterMs` when the provider says when to try again.
 */
export class DeliveryRetryableError extends Error {
  readonly retryAfterMs: number | undefined;

  constructor(
    message: string,
    options: { cause?: unknown; retryAfterMs?: number | undefined } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = "DeliveryRetryableError";
    this.retryAfterMs = options.retryAfterMs;
  }
}

// Another delivery of the Conversation holds the lock. It sends the rows that
// are pending when it looks again, so this one only checks back soon.
const LOCK_MISS_DELAY_MS = 1_000;
// A row fails after this many retryable failures, so the rows after it are
// not stuck behind it.
const MAX_DELIVERY_ATTEMPTS = 5;
// A retryable send waits longer after each attempt, unless the sender's error
// says when to retry.
const RETRY_BASE_DELAY_MS = 1_000;
const RETRY_MAX_DELAY_MS = 60_000;

const tryLockResultSchema = z.object({
  rows: z.tuple([z.object({ locked: z.boolean() })]),
});

/**
 * Sends the Conversation's pending outbox rows in event order, each to the
 * Destination stored on its row. To try again later, it sends the message
 * that the Turn ended again, with a delay. `botName` authors the replies in
 * main's events.
 */
export async function deliverTurn(
  { executor, queue }: Pick<EngineContext, "executor" | "queue">,
  message: TurnEndedMessage,
  delivery: Delivery,
  botName: string,
): Promise<void> {
  while (true) {
    // oxlint-disable-next-line no-await-in-loop -- Rows go out one at a time, in event order.
    const next = await executor.transaction(() =>
      sendNextRow({ executor }, message.conversationId, delivery, botName),
    );
    if (next.kind === "idle") {
      return;
    }
    if (next.kind === "later") {
      // oxlint-disable-next-line no-await-in-loop -- The loop ends here.
      await publishTurnEnded({ queue }, message, { delayMs: next.delayMs });
      return;
    }
  }
}

type NextRow =
  | { kind: "idle" }
  | { kind: "settled" }
  | { kind: "later"; delayMs: number };

/**
 * Sends the Conversation's first pending row, if this transaction gets the
 * Conversation's lock and the row's Turn has ended. A retryable failure
 * leaves the row pending, so the rows after it wait.
 */
async function sendNextRow(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
  delivery: Pick<Delivery, "send">,
  botName: string,
): Promise<NextRow> {
  const db = executor.db();
  const lock = tryLockResultSchema.parse(
    await db.execute(
      sql`select pg_try_advisory_xact_lock(hashtext(${`junior:delivery:${conversationId}`})) as locked`,
    ),
  );
  if (!lock.rows[0].locked) {
    return { kind: "later", delayMs: LOCK_MISS_DELAY_MS };
  }
  const [row] = await db
    .select({
      id: juniorTurnOutbox.id,
      turnId: juniorTurnOutbox.turnId,
      eventSeq: juniorTurnOutbox.eventSeq,
      destination: juniorTurnOutbox.destination,
      attempts: juniorTurnOutbox.attempts,
      turnState: juniorTurns.state,
    })
    .from(juniorTurnOutbox)
    .innerJoin(juniorTurns, eq(juniorTurns.id, juniorTurnOutbox.turnId))
    .where(
      and(
        eq(juniorTurnOutbox.conversationId, conversationId),
        eq(juniorTurnOutbox.state, "pending"),
      ),
    )
    .orderBy(asc(juniorTurnOutbox.eventSeq))
    .limit(1);
  // The row's Turn is still running. Its end sends the message that sends it.
  if (!row || row.turnState === "queued" || row.turnState === "running") {
    return { kind: "idle" };
  }
  // As main, a detached Conversation gets no Event Turn reply, now or after
  // the person attaches it again. A person's own Turn still replies.
  if (
    (await findTurnSource({ executor }, row.turnId))?.kind === "event" &&
    (await isConversationDeliveryPaused(conversationId))
  ) {
    await db
      .update(juniorTurnOutbox)
      .set({ state: "skipped", updatedAt: new Date() })
      .where(eq(juniorTurnOutbox.id, row.id));
    return { kind: "settled" };
  }
  const markFailed = async (error: string) => {
    await db
      .update(juniorTurnOutbox)
      .set({ state: "failed", error, updatedAt: new Date() })
      .where(eq(juniorTurnOutbox.id, row.id));
    return { kind: "settled" } as const;
  };
  // Core stores the Destination without reading it, so a Source can write one
  // that this deployment cannot send to.
  const parsed = destinationSchema.safeParse(row.destination);
  if (!parsed.success) {
    logException(parsed.error, "turn.delivery.failed", {
      "gen_ai.conversation.id": conversationId,
    });
    return markFailed("The Destination is not valid");
  }
  const destination = parsed.data;
  const [event] = await db
    .select()
    .from(juniorConversationEvents)
    .where(
      and(
        eq(juniorConversationEvents.conversationId, conversationId),
        eq(juniorConversationEvents.seq, row.eventSeq),
      ),
    );
  const noticeText = event ? compat__failureNoticeText(event) : undefined;
  const text =
    noticeText ??
    (event ? (replyText(event) ?? runAnswerReplyText(event)) : undefined);
  if (!text) {
    return markFailed("The event is not a reply");
  }
  let result: Awaited<ReturnType<Delivery["send"]>>;
  try {
    result = await delivery.send({ conversationId, destination, text });
  } catch (error) {
    const attempts = row.attempts + 1;
    if (
      error instanceof DeliveryRetryableError &&
      attempts < MAX_DELIVERY_ATTEMPTS
    ) {
      await db
        .update(juniorTurnOutbox)
        .set({ attempts, updatedAt: new Date() })
        .where(eq(juniorTurnOutbox.id, row.id));
      return { kind: "later", delayMs: retryDelayMs(error, attempts) };
    }
    logException(error, "turn.delivery.failed", {
      "gen_ai.conversation.id": conversationId,
    });
    await db
      .update(juniorTurnOutbox)
      .set({
        state: "failed",
        attempts,
        error: error instanceof Error ? error.message : String(error),
        updatedAt: new Date(),
      })
      .where(eq(juniorTurnOutbox.id, row.id));
    return { kind: "settled" };
  }
  // A failed write after the send is not a failed send, so it is not caught.
  const now = new Date();
  await db
    .update(juniorTurnOutbox)
    .set({
      state: "sent",
      sentAt: now,
      updatedAt: now,
      providerMessageId: result.providerMessageId ?? null,
    })
    .where(eq(juniorTurnOutbox.id, row.id));
  await compat__writeReplyDelivered(
    { executor },
    {
      botName,
      conversationId,
      turnId: row.turnId,
      reply: {
        eventSeq: row.eventSeq,
        text,
        createdAtMs: now.getTime(),
        destination,
        ...(result.providerMessageId
          ? { providerMessageId: result.providerMessageId }
          : undefined),
      },
      ...(result.providerConversationId
        ? { providerConversationId: result.providerConversationId }
        : undefined),
      messageWritten: noticeText !== undefined,
    },
  );
  if (result.providerMessageId) {
    await recordDispatchResultMessage(
      { executor },
      {
        conversationId,
        turnId: row.turnId,
        providerMessageId: result.providerMessageId,
      },
    );
  }
  return { kind: "settled" };
}

/**
 * The wait before the next try of a retryable send. The cap keeps a row that
 * waits for its retry well inside the sweep's stale window.
 */
function retryDelayMs(error: DeliveryRetryableError, attempts: number): number {
  return Math.min(
    error.retryAfterMs ?? RETRY_BASE_DELAY_MS * 2 ** (attempts - 1),
    RETRY_MAX_DELAY_MS,
  );
}
