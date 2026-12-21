import type { AppContext } from "@/app/context-types";
import { destinationSchema, type Destination } from "@sentry/junior-plugin-api";
import { and, eq, inArray } from "drizzle-orm";
import type { ThreadEvent, NewThreadEvent } from "@/threads/history";
import { toStoredThreadMessage } from "@/threads/messages";
import { selectMessageCardRefs } from "@/threads/pending-cards";
import { threadTakesDestination } from "@/threads/destination-rule";
import { claimProviderThread } from "@/threads/sql/bindings";
import { createSqlThreadEventStore } from "@/threads/sql/history";
import { createSqlStore } from "@/threads/sql/store";
import { startLocationSlackThread } from "@/threads/sql/location";
import { mapBounded } from "@/fan-out";
import { normalizeThreadText } from "@/chat/services/thread-memory";
import type { EngineContext } from "@/core/engine-context";
import { findTurnDestination } from "@/core/turn/inbox";
import {
  findTurnReplies,
  replyText,
  turnEventKeyPrefix,
} from "@/core/turn/replies";
import { findTurn, type TurnRecord } from "@/core/turn/state";
import { juniorThreadEvents, juniorTurnOutbox } from "@/db/schema";
import {
  answerDestinations,
  runAnswerReplyText,
} from "@/turn-steps/run-answer";
import type { HostEngineContext } from "@/turn-steps/engine-context";
import { findTurnRequesterSource } from "@/turn-steps/requester";
import { readTurnThread } from "@/turn-steps/turn-behavior";

type Executor = Pick<EngineContext, "executor">;

type CompatReply = {
  eventSeq: number;
  text: string;
  createdAtMs: number;
  destination?: Destination;
  providerMessageId?: string;
};

export async function compat__writeReplySettled(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  args: {
    botName: string;
    threadId: string;
    turnId: string;
    eventSeq: number;
    text: string;
    createdAtMs: number;
  },
): Promise<void> {
  const rows = await executor
    .db()
    .select({
      destination: juniorTurnOutbox.destination,
      destinationKey: juniorTurnOutbox.destinationKey,
      providerMessageId: juniorTurnOutbox.providerMessageId,
      state: juniorTurnOutbox.state,
    })
    .from(juniorTurnOutbox)
    .where(
      and(
        eq(juniorTurnOutbox.threadId, args.threadId),
        eq(juniorTurnOutbox.eventSeq, args.eventSeq),
      ),
    );
  if (rows.some((row) => row.state === "pending")) {
    return;
  }
  const order = (await answerDestinations({ executor }, args.turnId))?.map(
    (place) => place.key,
  );
  const rank = (key: string | null) => order?.indexOf(key ?? "") ?? 0;
  let last: (typeof rows)[number] | undefined;
  for (const row of rows) {
    if (
      row.state === "sent" &&
      (!last || rank(row.destinationKey) >= rank(last.destinationKey))
    ) {
      last = row;
    }
  }
  if (!last) {
    return;
  }
  const destination = destinationSchema.safeParse(last.destination).data;
  await createSqlThreadEventStore(executor, state).append(
    args.threadId,
    await compatReplyEvents(
      { executor, state },
      args.threadId,
      args.turnId,
      [
        {
          eventSeq: args.eventSeq,
          text: args.text,
          createdAtMs: args.createdAtMs,
          ...(destination ? { destination } : undefined),
          ...(last.providerMessageId
            ? { providerMessageId: last.providerMessageId }
            : undefined),
        },
      ],
      args.botName,
    ),
  );
}

export async function compat__writeOpenTurnReplies(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  args: { threadId: string; turnId: string; botName: string },
): Promise<void> {
  if ((await findTurnDestination({ executor }, args.turnId)) !== null) {
    return;
  }
  const turn = await findTurn({ executor }, args.turnId);
  if (!turn || (turn.state !== "queued" && turn.state !== "running")) {
    return;
  }
  const replies = (
    await findTurnReplies({ executor }, turn.threadId, turn.turnId)
  ).flatMap((row) => {
    const text = replyText(row);
    return text
      ? [{ eventSeq: row.seq, text, createdAtMs: row.createdAt.getTime() }]
      : [];
  });
  if (replies.length === 0) {
    return;
  }
  const { behavior } = await readTurnThread({ executor }, turn, {
    source: await findTurnRequesterSource({ executor }, turn),
  });
  if (behavior.gated) {
    return;
  }
  await createSqlThreadEventStore(executor, state).append(
    turn.threadId,
    await compatReplyEvents(
      { executor, state },
      turn.threadId,
      turn.turnId,
      replies,
      args.botName,
    ),
  );
}

export async function compat__bindReplySlackThread(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  args: {
    threadId: string;
    destination: Destination;
    providerThreadId: string;
  },
): Promise<void> {
  const { destination } = args;
  if (
    destination.platform !== "slack" ||
    !threadTakesDestination(
      await createSqlStore(executor, state).get({
        threadId: args.threadId,
      }),
      destination,
    )
  ) {
    return;
  }
  const binding = {
    threadId: args.threadId,
    provider: "slack",
    providerTenantId: destination.teamId,
    providerDestinationId: destination.channelId,
    providerThreadId: args.providerThreadId,
  };
  if (await claimProviderThread(executor, binding)) {
    await startLocationSlackThread(executor, binding);
  }
}

export async function compat__undeliveredReplyEvents(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  turn: Pick<TurnRecord, "threadId" | "turnId">,
  replies: Awaited<ReturnType<typeof findTurnReplies>>,
  settled: Array<{ eventSeq: number; state: string }>,
  botName: string,
): Promise<NewThreadEvent[]> {
  const skipped = settled.flatMap((row) =>
    row.state === "skipped" ? [row.eventSeq] : [],
  );
  const unrouted =
    (await findTurnDestination({ executor }, turn.turnId)) === null;
  const undeliveredRows = [
    ...(unrouted
      ? replies
      : replies.filter((row) => skipped.includes(row.seq))),
    ...(await findAnswerEvents({ executor }, turn.threadId, skipped)),
  ];
  const undelivered = undeliveredRows.flatMap((row) => {
    const text = replyText(row) ?? runAnswerReplyText(row);
    return text
      ? [{ eventSeq: row.seq, text, createdAtMs: row.createdAt.getTime() }]
      : [];
  });
  return await compatReplyEvents(
    { executor, state },
    turn.threadId,
    turn.turnId,
    undelivered,
    botName,
  );
}

async function findAnswerEvents(
  { executor }: Executor,
  threadId: string,
  seqs: number[],
) {
  if (seqs.length === 0) {
    return [];
  }
  const rows = await executor
    .db()
    .select()
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.threadId, threadId),
        inArray(juniorThreadEvents.seq, seqs),
      ),
    );
  return rows.filter((row) => runAnswerReplyText(row) !== undefined);
}

async function compatReplyEvents(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  threadId: string,
  turnId: string,
  replies: CompatReply[],
  botName: string,
): Promise<NewThreadEvent[]> {
  if (replies.length === 0) {
    return [];
  }
  const requesterSource = await findTurnRequesterSource(
    { executor },
    { turnId },
  );
  const events = createSqlThreadEventStore(executor, state);
  const cards = await mapBounded(replies, (reply) =>
    selectMessageCardRefs(
      { events, executor, state },
      threadId,
      reply.eventSeq,
    ),
  );
  return replies.flatMap((reply, index) => {
    const objectCards = cards[index] ?? [];
    const meta = {
      ...(objectCards.length > 0 ? { objectCards } : undefined),
      ...(reply.destination?.platform === "slack"
        ? {
            source: "slack" as const,
            ...(reply.providerMessageId
              ? { slackTs: reply.providerMessageId }
              : undefined),
          }
        : requesterSource?.kind === "web"
          ? { source: "web" as const }
          : undefined),
    };
    const message = toStoredThreadMessage({
      id: compat__replyMessageId(turnId, reply.eventSeq),
      role: "assistant",
      text: normalizeThreadText(reply.text),
      createdAtMs: reply.createdAtMs,
      author: { userName: botName, isBot: true },
      ...(Object.keys(meta).length > 0 ? { meta } : undefined),
    });
    return [
      {
        idempotencyKey: `message:${message.messageId}`,
        turnId,
        createdAtMs: message.createdAtMs,
        data: {
          type: "message" as const,
          messageId: message.messageId,
          role: message.role,
          text: message.text,
          ...(message.meta ? { meta: message.meta } : undefined),
        },
      },
    ];
  });
}

function compat__replyMessageId(turnId: string, eventSeq: number): string {
  return `${turnId}:assistant:${eventSeq}`;
}

export async function compat__loadReplyAgentMessage(
  app: Pick<AppContext, "sql" | "stores">,
  threadId: string,
  messageId: string,
): Promise<ThreadEvent | undefined> {
  const match = /^(.+):assistant:(\d{1,9})$/.exec(messageId);
  if (!match) return undefined;
  const [, turnId, seq] = match;
  const [row] = await app.sql
    .db()
    .select({ idempotencyKey: juniorThreadEvents.idempotencyKey })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.threadId, threadId),
        eq(juniorThreadEvents.seq, Number(seq)),
        eq(juniorThreadEvents.type, "assistant_message"),
      ),
    );
  const key = row?.idempotencyKey;
  return key?.startsWith(turnEventKeyPrefix(turnId!))
    ? await app.stores.events.loadByIdempotencyKey(threadId, key)
    : undefined;
}
