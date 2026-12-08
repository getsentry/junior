// Delivery of a Turn's messages to their Destinations. Core writes an outbox
// row for each message and Destination and says when the Turn ended. Each
// Destination of a Conversation is a stream whose rows go out in event order
// under the stream's lock, so a retry on one does not hold the others. Each
// send commits its own row, so a failure sends no other post again.
import type { AppContext } from "@/app/context-types";
import { and, asc, eq, sql } from "drizzle-orm";
import * as z from "zod";
import { destinationSchema, type Destination } from "@sentry/junior-plugin-api";
import { isConversationDeliveryPaused } from "@/conversations/delivery-pause";
import { mapBounded } from "@/core/fan-out";
import { logException } from "@/chat/logging";
import { persistWithRetry } from "@/chat/services/persist-retry";
import type { QueueConsumer } from "@/core/queue-provider";
import { findTurnSource } from "@/core/turn/inbox";
import { wakeForInput } from "@/core/turn/schedule";
import { replyText } from "@/core/turn/replies";
import {
  answerDestinations,
  runAnswerReplyText,
} from "@/turn-steps/run-answer";
import {
  compat__bindReplySlackThread,
  compat__failureNoticeText,
  compat__writeReplySettled,
  compat__writeTurnEnded,
} from "@/delivery/compat__turn-ended";
import {
  deliverToConversation,
  type ConversationWake,
} from "@/delivery/conversation";
import {
  conversationDestinationSchema,
  watchDestinationSchema,
} from "@/delivery/destination";
import {
  deliveryStreamLockKey,
  publishDeliveryRetry,
  readDeliveryRetryMessages,
  type DeliveryStream,
} from "@/delivery/retry";
import {
  recordReplyFailed,
  replyFailedNoticeText,
} from "@/delivery/reply-failed";
import { deliverToWatch } from "@/delivery/watch";
import {
  juniorConversationEvents,
  juniorTurnOutbox,
  juniorTurns,
} from "@/db/schema";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import type { HostEngineContext } from "@/turn-steps/engine-context";

// What delivery reads, and what it writes to another Conversation's inbox
// or Watch.
type DeliveryApp = Pick<
  AppContext,
  "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
>;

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
    /** The Turn whose reply or notice this is. */
    turnId: string;
    /** The event of the Turn reply that `text` is. A notice has none. */
    replyEventSeq?: number;
  }) => Promise<{
    providerMessageId?: string;
    /** The provider thread that the reply started, such as a Slack thread. */
    providerConversationId?: string;
  }>;
};

/**
 * A send that the Destination refused for good. `notify` says whether the
 * Turn's Destination gets a failure notice. Any other error that is not
 * retryable notifies.
 */
export class DeliveryRejectedError extends Error {
  readonly notify: boolean;

  constructor(message: string, options: { cause?: unknown; notify: boolean }) {
    super(message, { cause: options.cause });
    this.name = "DeliveryRejectedError";
    this.notify = options.notify;
  }
}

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

// Another delivery of the stream holds the lock. It sends the rows that are
// pending when it looks again, so this one stops and checks back soon.
const LOCK_MISS_DELAY_MS = 1_000;
// A row fails after this many retryable failures, so the rows after it are
// not stuck behind it.
const MAX_DELIVERY_ATTEMPTS = 5;
// A retryable send waits longer after each attempt, unless the sender's error
// says when to retry.
const RETRY_BASE_DELAY_MS = 1_000;
const RETRY_MAX_DELAY_MS = 60_000;

/**
 * The longest time that Delivery keeps retrying one row before it fails it:
 * every retry after the first try waits at most `RETRY_MAX_DELAY_MS`.
 */
export const DELIVERY_SEND_WINDOW_MS =
  (MAX_DELIVERY_ATTEMPTS - 1) * RETRY_MAX_DELAY_MS;

const tryLockResultSchema = z.object({
  rows: z.tuple([z.object({ locked: z.boolean() })]),
});

/**
 * Sends the Conversation's pending outbox rows, one stream per Destination,
 * each in event order. `botName` authors the replies in main's events.
 */
export async function deliverConversation(
  app: DeliveryApp,
  {
    executor,
    queue,
    state,
    queueSecret,
    tracer,
  }: Pick<
    HostEngineContext,
    "executor" | "queue" | "queueSecret" | "tracer" | "state"
  >,
  conversationId: string,
  delivery: Delivery,
  botName: string,
  compat__mainWorkQueue: ConversationWorkQueue,
): Promise<void> {
  const pending = await executor
    .db()
    .select({
      destinationKey: juniorTurnOutbox.destinationKey,
      eventSeq: juniorTurnOutbox.eventSeq,
      turnId: juniorTurnOutbox.turnId,
    })
    .from(juniorTurnOutbox)
    .where(
      and(
        eq(juniorTurnOutbox.conversationId, conversationId),
        eq(juniorTurnOutbox.state, "pending"),
      ),
    )
    .orderBy(asc(juniorTurnOutbox.eventSeq));
  for (const destinationKey of await streamOrder({ executor }, pending)) {
    // oxlint-disable-next-line no-await-in-loop -- One sender at a time keeps the Conversation's posts in a stable order.
    const held = await deliverStream(
      app,
      { executor, queue, queueSecret, tracer, state },
      { conversationId, destinationKey },
      delivery,
      botName,
      compat__mainWorkQueue,
    );
    // The holder sends this stream, then the streams after it, so a later
    // stream does not post first. The retry message sends what it missed.
    if (held) {
      return;
    }
  }
}

// Streams go in the order of their first pending reply. The copies of one
// reply go in the order of its Turn's answer Destinations, as main posts an
// Automation run's outcomes (src/chat/providers/slack/turn.ts
// deliverAssistantMessage).
async function streamOrder(
  engineCtx: Pick<HostEngineContext, "executor">,
  pending: { destinationKey: string; eventSeq: number; turnId: string }[],
): Promise<string[]> {
  const first = new Map<string, { eventSeq: number; turnId: string }>();
  for (const row of pending) {
    if (!first.has(row.destinationKey)) first.set(row.destinationKey, row);
  }
  const turnIds = [...new Set([...first.values()].map((row) => row.turnId))];
  const orders = new Map(
    await mapBounded(
      turnIds,
      async (turnId) =>
        [
          turnId,
          (await answerDestinations(engineCtx, turnId))?.map(
            (place) => place.key,
          ) ?? [],
        ] as const,
    ),
  );
  const rank = (key: string, turnId: string) => {
    const index = orders.get(turnId)?.indexOf(key) ?? -1;
    return index === -1 ? Number.MAX_SAFE_INTEGER : index;
  };
  return [...first]
    .sort(
      ([aKey, a], [bKey, b]) =>
        a.eventSeq - b.eventSeq ||
        rank(aKey, a.turnId) - rank(bKey, b.turnId) ||
        aKey.localeCompare(bKey),
    )
    .map(([key]) => key);
}

/**
 * The queue consumer of the messages that try a stream again. It sends the
 * stream's whole Conversation, so its other streams keep their order. The
 * host mounts it on `engineCtx.queue`.
 */
export function deliveryRetryConsumer(
  app: DeliveryApp,
  engineCtx: HostEngineContext,
  delivery: Delivery,
  botName: string,
  compat__mainWorkQueue: ConversationWorkQueue,
): QueueConsumer {
  return readDeliveryRetryMessages(engineCtx, ({ conversationId }) =>
    deliverConversation(
      app,
      engineCtx,
      conversationId,
      delivery,
      botName,
      compat__mainWorkQueue,
    ),
  );
}

/**
 * Sends the stream's pending rows in event order. To try again later, it
 * sends the stream's retry message, with a delay. Returns true when another
 * delivery holds the stream.
 */
async function deliverStream(
  app: DeliveryApp,
  {
    executor,
    queue,
    queueSecret,
    tracer,
    state,
  }: Pick<
    HostEngineContext,
    "executor" | "queue" | "queueSecret" | "tracer" | "state"
  >,
  stream: DeliveryStream,
  delivery: Delivery,
  botName: string,
  compat__mainWorkQueue: ConversationWorkQueue,
): Promise<boolean> {
  const settledTurnIds = new Set<string>();
  let held = false;
  while (true) {
    // oxlint-disable-next-line no-await-in-loop -- Rows go out one at a time, in event order.
    const next = await executor.transaction(() =>
      sendNextRow(
        app,
        { executor, state },
        stream,
        delivery,
        botName,
        compat__mainWorkQueue,
      ),
    );
    if (next.kind === "watch") {
      // oxlint-disable-next-line no-await-in-loop -- After the pick's commit.
      await deliverToWatch(
        app,
        { executor, state },
        { ...next, conversationId: stream.conversationId },
      );
      settledTurnIds.add(next.turnId);
      continue;
    }
    if (next.kind === "settled") {
      settledTurnIds.add(next.turnId);
      if (next.wake) {
        // oxlint-disable-next-line no-await-in-loop -- After the row's commit.
        await wakeForInput(
          { queue, queueSecret, tracer },
          {
            conversationId: next.wake.conversationId,
            idempotencyKey: next.wake.inboundMessageId,
          },
        );
      }
      continue;
    }
    if (next.kind === "held") {
      held = true;
      // oxlint-disable-next-line no-await-in-loop -- The loop ends here.
      await publishDeliveryRetry({ queue, queueSecret, tracer }, stream, {
        delayMs: LOCK_MISS_DELAY_MS,
      });
    }
    if (next.kind === "later") {
      // oxlint-disable-next-line no-await-in-loop -- The loop ends here.
      await publishDeliveryRetry({ queue, queueSecret, tracer }, stream, {
        delayMs: next.delayMs,
        ...(next.idempotencyKey && { idempotencyKey: next.idempotencyKey }),
      });
    }
    break;
  }
  // Compat: main's end event of a Turn comes after its last reply settles,
  // which a retry can do long after the Turn-ended message.
  for (const turnId of settledTurnIds) {
    // oxlint-disable-next-line no-await-in-loop -- Few Turns settle in one pass.
    await compat__writeTurnEnded(
      { executor, state },
      { conversationId: stream.conversationId, turnId },
      botName,
      "skip",
    );
  }
  return held;
}

type NextRow =
  | { kind: "idle" }
  | { kind: "held" }
  | {
      kind: "settled";
      turnId: string;
      /** The inbox to wake after the commit. */
      wake?: ConversationWake;
    }
  | { kind: "later"; delayMs: number; idempotencyKey?: string }
  | {
      /** A row bound for a Watch, to send after this transaction. */
      kind: "watch";
      rowId: string;
      eventSeq: number;
      turnId: string;
      watchId: string;
    };

/** One retry message per row and attempt, however often it is sent. */
function retryKey(rowId: string, attempts: number): string {
  return `delivery-retry:${rowId}:${attempts}`;
}

/**
 * Sends the stream's first pending row, if this transaction gets the
 * stream's lock and its retry wait is over. A row bound for a Watch or a
 * Conversation also waits for its Turn's end. A retryable failure leaves
 * the row pending, so the stream's rows after it wait.
 */
async function sendNextRow(
  app: DeliveryApp,
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  { conversationId, destinationKey }: DeliveryStream,
  delivery: Pick<Delivery, "send">,
  botName: string,
  compat__mainWorkQueue: ConversationWorkQueue,
): Promise<NextRow> {
  const db = executor.db();
  const lock = tryLockResultSchema.parse(
    await db.execute(
      sql`select pg_try_advisory_xact_lock(hashtext(${deliveryStreamLockKey({ conversationId, destinationKey })})) as locked`,
    ),
  );
  if (!lock.rows[0].locked) {
    return { kind: "held" };
  }
  const [row] = await db
    .select({
      id: juniorTurnOutbox.id,
      turnId: juniorTurnOutbox.turnId,
      eventSeq: juniorTurnOutbox.eventSeq,
      destination: juniorTurnOutbox.destination,
      attempts: juniorTurnOutbox.attempts,
      turnState: juniorTurns.state,
      // The database's clock sets and reads the wait, so app clocks agree.
      waitMs:
        sql<number>`greatest(0, ceil(extract(epoch from (${juniorTurnOutbox.nextAttemptAt} - now())) * 1000))`.mapWith(
          Number,
        ),
    })
    .from(juniorTurnOutbox)
    .innerJoin(juniorTurns, eq(juniorTurns.id, juniorTurnOutbox.turnId))
    .where(
      and(
        eq(juniorTurnOutbox.conversationId, conversationId),
        eq(juniorTurnOutbox.destinationKey, destinationKey),
        eq(juniorTurnOutbox.state, "pending"),
      ),
    )
    .orderBy(asc(juniorTurnOutbox.eventSeq))
    .limit(1);
  if (!row) {
    return { kind: "idle" };
  }
  const toWatch = watchDestinationSchema.safeParse(row.destination);
  const toConversation = conversationDestinationSchema.safeParse(
    row.destination,
  );
  // A reply goes out while its Turn runs, as main posts each tool-free
  // message (src/chat/agent/index.ts:1011-1028). A Watch or another
  // Conversation gets its rows after the Turn ends, whose message sends them.
  if (
    (row.turnState === "queued" || row.turnState === "running") &&
    (toWatch.success || toConversation.success)
  ) {
    return { kind: "idle" };
  }
  // A redelivered message during the wait sends nothing early. Its retry
  // message is sent again in case the first send was lost after the commit.
  if (row.waitMs > 0) {
    return {
      kind: "later",
      delayMs: row.waitMs,
      idempotencyKey: retryKey(row.id, row.attempts),
    };
  }
  if (toWatch.success) {
    return {
      kind: "watch",
      rowId: row.id,
      eventSeq: row.eventSeq,
      turnId: row.turnId,
      watchId: toWatch.data.watchId,
    };
  }
  if (toConversation.success) {
    return await sendToConversation(
      app,
      { executor },
      { ...row, conversationId },
      compat__mainWorkQueue,
    );
  }
  // As main, a detached Conversation gets no Event Turn reply, now or after
  // the person attaches it again. A person's own Turn still replies.
  if (
    (await findTurnSource({ executor }, row.turnId))?.kind === "event" &&
    (await isConversationDeliveryPaused(app, conversationId))
  ) {
    await db
      .update(juniorTurnOutbox)
      .set({ state: "skipped", nextAttemptAt: null, updatedAt: new Date() })
      .where(eq(juniorTurnOutbox.id, row.id));
    return { kind: "settled", turnId: row.turnId };
  }
  const markFailed = async (error: string) => {
    await db
      .update(juniorTurnOutbox)
      .set({
        state: "failed",
        error,
        nextAttemptAt: null,
        updatedAt: new Date(),
      })
      .where(eq(juniorTurnOutbox.id, row.id));
    return { kind: "settled", turnId: row.turnId } as const;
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
  const noticeText = event
    ? (compat__failureNoticeText(event) ?? replyFailedNoticeText(app, event))
    : undefined;
  const text =
    noticeText ??
    (event ? (replyText(event) ?? runAnswerReplyText(event)) : undefined);
  if (!text) {
    return markFailed("The event is not a reply");
  }
  // Compat: main's message for the event, once all its rows settle.
  const writeSettled = async (createdAtMs: number) => {
    if (noticeText === undefined) {
      await compat__writeReplySettled(
        { executor, state },
        {
          botName,
          conversationId,
          turnId: row.turnId,
          eventSeq: row.eventSeq,
          text,
          createdAtMs,
        },
      );
    }
  };
  let result: Awaited<ReturnType<Delivery["send"]>>;
  try {
    result = await delivery.send({
      conversationId,
      destination,
      text,
      turnId: row.turnId,
      // A notice carries no cards.
      ...(noticeText === undefined
        ? { replyEventSeq: row.eventSeq }
        : undefined),
    });
  } catch (error) {
    const attempts = row.attempts + 1;
    if (
      error instanceof DeliveryRetryableError &&
      attempts < MAX_DELIVERY_ATTEMPTS
    ) {
      const delayMs = retryDelayMs(error, attempts);
      await db
        .update(juniorTurnOutbox)
        .set({
          attempts,
          nextAttemptAt: sql`now() + make_interval(secs => ${delayMs / 1000})`,
          updatedAt: new Date(),
        })
        .where(eq(juniorTurnOutbox.id, row.id));
      return {
        kind: "later",
        delayMs,
        idempotencyKey: retryKey(row.id, attempts),
      };
    }
    const eventId = logException(error, "turn.delivery.failed", {
      "gen_ai.conversation.id": conversationId,
    });
    await db
      .update(juniorTurnOutbox)
      .set({
        state: "failed",
        attempts,
        nextAttemptAt: null,
        error: error instanceof Error ? error.message : String(error),
        updatedAt: new Date(),
      })
      .where(eq(juniorTurnOutbox.id, row.id));
    if (noticeText === undefined) {
      await recordReplyFailed(
        { executor, state },
        {
          conversationId,
          turnId: row.turnId,
          rowId: row.id,
          failure: {
            replyEventSeq: row.eventSeq,
            notify:
              error instanceof DeliveryRejectedError ? error.notify : true,
            eventId,
          },
        },
      );
    }
    await writeSettled(Date.now());
    return { kind: "settled", turnId: row.turnId };
  }
  const now = new Date();
  await db
    .update(juniorTurnOutbox)
    .set({
      state: "sent",
      nextAttemptAt: null,
      sentAt: now,
      updatedAt: now,
      providerMessageId: result.providerMessageId ?? null,
    })
    .where(eq(juniorTurnOutbox.id, row.id));
  // A write that fails after the send must not roll the row back to
  // pending, or a retry posts the reply again. As main, it is tried a few
  // times, then logged (src/chat/providers/slack/turn.ts:935-962). Each try
  // is a savepoint, so its failure leaves this transaction usable.
  try {
    await persistWithRetry(() =>
      executor.transaction(async () => {
        if (result.providerConversationId) {
          await compat__bindReplySlackThread(
            { executor, state },
            {
              conversationId,
              destination,
              providerConversationId: result.providerConversationId,
            },
          );
        }
        await writeSettled(now.getTime());
      }),
    );
  } catch (error) {
    logException(error, "turn.delivery.settle_failed", {
      "app.turn.id": row.turnId,
      "gen_ai.conversation.id": conversationId,
    });
  }
  return { kind: "settled", turnId: row.turnId };
}

// A row bound for another Conversation's inbox is written in this
// transaction, so it cannot fail halfway: it has no retry.
async function sendToConversation(
  app: DeliveryApp,
  { executor }: Pick<HostEngineContext, "executor">,
  row: { id: string; conversationId: string; eventSeq: number; turnId: string },
  compat__mainWorkQueue: ConversationWorkQueue,
): Promise<NextRow> {
  const db = executor.db();
  const [event] = await db
    .select({
      type: juniorConversationEvents.type,
      payload: juniorConversationEvents.payload,
    })
    .from(juniorConversationEvents)
    .where(
      and(
        eq(juniorConversationEvents.conversationId, row.conversationId),
        eq(juniorConversationEvents.seq, row.eventSeq),
      ),
    );
  const result = event
    ? await deliverToConversation(
        app,
        {
          conversationId: row.conversationId,
          turnId: row.turnId,
          event: { ...event.payload, type: event.type },
        },
        compat__mainWorkQueue,
      )
    : ({ state: "failed", error: "The event is not an agent update" } as const);
  const now = new Date();
  await db
    .update(juniorTurnOutbox)
    .set({
      state: result.state,
      nextAttemptAt: null,
      updatedAt: now,
      ...(result.state === "sent" ? { sentAt: now } : undefined),
      ...(result.state === "failed" ? { error: result.error } : undefined),
    })
    .where(eq(juniorTurnOutbox.id, row.id));
  return {
    kind: "settled",
    turnId: row.turnId,
    ...(result.state === "sent" && result.wake
      ? { wake: result.wake }
      : undefined),
  };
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
