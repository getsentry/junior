import type { AppContext } from "@/app/context-types";
import { and, asc, eq, sql } from "drizzle-orm";
import * as z from "zod";
import { destinationSchema, type Destination } from "@sentry/junior-plugin-api";
import { isThreadDeliveryPaused } from "@/threads/delivery-pause";
import { mapBounded } from "@/fan-out";
import { logException } from "@/chat/logging";
import { persistWithRetry } from "@/chat/services/persist-retry";
import type { QueueConsumer } from "@/queue/contract";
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
import { deliverToThread, type ThreadWake } from "@/delivery/thread";
import {
  threadDestinationSchema,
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
import { juniorThreadEvents, juniorTurnOutbox, juniorTurns } from "@/db/schema";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import type { HostEngineContext } from "@/turn-steps/engine-context";

type DeliveryApp = Pick<
  AppContext,
  "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
>;

export type Delivery = {
  send: (reply: {
    conversationId: string;
    destination: Destination;
    text: string;
    turnId: string;
    replyEventSeq?: number;
  }) => Promise<{
    providerMessageId?: string;
    providerConversationId?: string;
  }>;
};

export class DeliveryRejectedError extends Error {
  readonly notify: boolean;

  constructor(message: string, options: { cause?: unknown; notify: boolean }) {
    super(message, { cause: options.cause });
    this.name = "DeliveryRejectedError";
    this.notify = options.notify;
  }
}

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

const LOCK_MISS_DELAY_MS = 1_000;
const MAX_DELIVERY_ATTEMPTS = 5;
const RETRY_BASE_DELAY_MS = 1_000;
const RETRY_MAX_DELAY_MS = 60_000;

export const DELIVERY_SEND_WINDOW_MS =
  (MAX_DELIVERY_ATTEMPTS - 1) * RETRY_MAX_DELAY_MS;

const tryLockResultSchema = z.object({
  rows: z.tuple([z.object({ locked: z.boolean() })]),
});

export async function deliverThread(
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
  compat__mainWorkQueue: ThreadWorkQueue,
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
    if (held) {
      return;
    }
  }
}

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

export function deliveryRetryConsumer(
  app: DeliveryApp,
  engineCtx: HostEngineContext,
  delivery: Delivery,
  botName: string,
  compat__mainWorkQueue: ThreadWorkQueue,
): QueueConsumer {
  return readDeliveryRetryMessages(engineCtx, ({ conversationId }) =>
    deliverThread(
      app,
      engineCtx,
      conversationId,
      delivery,
      botName,
      compat__mainWorkQueue,
    ),
  );
}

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
  compat__mainWorkQueue: ThreadWorkQueue,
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
      wake?: ThreadWake;
    }
  | { kind: "later"; delayMs: number; idempotencyKey?: string }
  | {
      kind: "watch";
      rowId: string;
      eventSeq: number;
      turnId: string;
      watchId: string;
    };

function retryKey(rowId: string, attempts: number): string {
  return `delivery-retry:${rowId}:${attempts}`;
}

async function sendNextRow(
  app: DeliveryApp,
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  { conversationId, destinationKey }: DeliveryStream,
  delivery: Pick<Delivery, "send">,
  botName: string,
  compat__mainWorkQueue: ThreadWorkQueue,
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
  const toConversation = threadDestinationSchema.safeParse(row.destination);
  if (
    (row.turnState === "queued" || row.turnState === "running") &&
    (toWatch.success || toConversation.success)
  ) {
    return { kind: "idle" };
  }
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
    return await sendToThread(
      app,
      { executor },
      { ...row, conversationId },
      compat__mainWorkQueue,
    );
  }
  if (
    (await findTurnSource({ executor }, row.turnId))?.kind === "event" &&
    (await isThreadDeliveryPaused(app, conversationId))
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
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.conversationId, conversationId),
        eq(juniorThreadEvents.seq, row.eventSeq),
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

async function sendToThread(
  app: DeliveryApp,
  { executor }: Pick<HostEngineContext, "executor">,
  row: { id: string; conversationId: string; eventSeq: number; turnId: string },
  compat__mainWorkQueue: ThreadWorkQueue,
): Promise<NextRow> {
  const db = executor.db();
  const [event] = await db
    .select({
      type: juniorThreadEvents.type,
      payload: juniorThreadEvents.payload,
    })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.conversationId, row.conversationId),
        eq(juniorThreadEvents.seq, row.eventSeq),
      ),
    );
  const result = event
    ? await deliverToThread(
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

function retryDelayMs(error: DeliveryRetryableError, attempts: number): number {
  return Math.min(
    error.retryAfterMs ?? RETRY_BASE_DELAY_MS * 2 ** (attempts - 1),
    RETRY_MAX_DELAY_MS,
  );
}
