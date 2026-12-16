// Compat: exists only so main's readers keep working; delete it once they
// read `junior_turns`. Core writes only agent history, but the dashboard,
// status, ACP and the eval fixture read the visible messages and Turn
// lifecycle events. This writes them for a core Turn's replies and end, with
// main's shapes and idempotency keys, as `commitAcceptedReply` does.
import { closeRequests, failTurnRequests } from "@/lead/requests";
import type { AppContext } from "@/app/context-types";
import { destinationSchema, type Destination } from "@sentry/junior-plugin-api";
import { and, eq, inArray } from "drizzle-orm";
import * as z from "zod";
import type { ThreadEvent, NewThreadEvent } from "@/threads/history";
import { toStoredThreadMessage } from "@/threads/messages";
import { selectMessageCardRefs } from "@/threads/pending-cards";
import { threadTakesDestination } from "@/threads/destination-rule";
import { claimProviderThread } from "@/threads/sql/bindings";
import { compat__recordCoreProgress } from "@/threads/sql/compat__core-work";
import { createSqlThreadEventStore } from "@/threads/sql/history";
import { createSqlStore } from "@/threads/sql/store";
import { startLocationSlackThread } from "@/threads/sql/location";
import {
  turnEndStatus,
  type ThreadStatusWrite,
} from "@/threads/sql/stored-status";
import { turnTerminalKey } from "@/threads/turn-lifecycle";
import { listWatches } from "@/chat/events/store";
import { leadReactions, readTurnAnswer } from "@/chat/turn-answer";
import { loadTurnAgentHistoryEntries } from "@/core/history/read";
import { mapBounded } from "@/fan-out";
import { normalizeThreadText } from "@/chat/services/thread-memory";
import { asksPerson } from "@/chat/services/turn-result";
import type { EngineContext } from "@/core/engine-context";
import type { TurnEndedMessage } from "@/core/turn/ended";
import { findTurnDestination, findTurnInputs } from "@/core/turn/inbox";
import {
  findTurnReplies,
  replyText,
  turnEventKeyPrefix,
} from "@/core/turn/replies";
import { findTurn, type TurnRecord } from "@/core/turn/state";
import { juniorThreadEvents, juniorTurnOutbox } from "@/db/schema";
import {
  threadDestinationSchema,
  watchDestinationSchema,
} from "@/delivery/destination";
import { compat__personMessageId } from "@/turn-steps/compat__message-id";
import { compat__turnFailureLabels } from "@/turn-steps/compat__turn-failure";
import {
  answerDestinations,
  runAnswerReplyText,
} from "@/turn-steps/run-answer";
import { findReplyFailure, type ReplyFailure } from "@/delivery/reply-failed";
import { TurnRepliesPendingError } from "@/delivery/turn-replies";
import type { HostEngineContext } from "@/turn-steps/engine-context";
import { findTurnRequesterSource } from "@/turn-steps/requester";
import { readTurnThread } from "@/turn-steps/turn-behavior";

type Executor = Pick<EngineContext, "executor">;

const SENTRY_EVENT_ID = /^[a-f0-9]{32}$/i;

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
    conversationId: string;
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
        eq(juniorTurnOutbox.conversationId, args.conversationId),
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
    args.conversationId,
    await compatReplyEvents(
      { executor, state },
      args.conversationId,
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
  args: { conversationId: string; turnId: string; botName: string },
): Promise<void> {
  if ((await findTurnDestination({ executor }, args.turnId)) !== null) {
    return;
  }
  const turn = await findTurn({ executor }, args.turnId);
  if (!turn || (turn.state !== "queued" && turn.state !== "running")) {
    return;
  }
  const replies = (
    await findTurnReplies({ executor }, turn.conversationId, turn.turnId)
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
    turn.conversationId,
    await compatReplyEvents(
      { executor, state },
      turn.conversationId,
      turn.turnId,
      replies,
      args.botName,
    ),
  );
}

export async function compat__bindReplySlackThread(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  args: {
    conversationId: string;
    destination: Destination;
    providerConversationId: string;
  },
): Promise<void> {
  const { destination } = args;
  if (
    destination.platform !== "slack" ||
    !threadTakesDestination(
      await createSqlStore(executor, state).get({
        conversationId: args.conversationId,
      }),
      destination,
    )
  ) {
    return;
  }
  const binding = {
    conversationId: args.conversationId,
    provider: "slack",
    providerTenantId: destination.teamId,
    providerDestinationId: destination.channelId,
    providerConversationId: args.providerConversationId,
  };
  if (await claimProviderThread(executor, binding)) {
    await startLocationSlackThread(executor, binding);
  }
}

const failureNoticeMessageId = (turnId: string) =>
  `${turnId}:assistant:failure`;

export const compat__isFailureNoticeMessageId = (messageId: string) =>
  messageId.endsWith(":assistant:failure");

const failureNoticePayloadSchema = z.object({
  messageId: z.string().endsWith(":assistant:failure"),
  role: z.literal("assistant"),
  text: z.string().min(1),
});

export async function compat__hasFailureNotice(
  { executor }: Pick<EngineContext, "executor">,
  turn: { conversationId: string; turnId: string },
): Promise<boolean> {
  const [row] = await executor
    .db()
    .select({ seq: juniorThreadEvents.seq })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.threadId, turn.conversationId),
        eq(
          juniorThreadEvents.idempotencyKey,
          `message:${failureNoticeMessageId(turn.turnId)}`,
        ),
      ),
    );
  return row !== undefined;
}

export async function compat__writeFailureNotice(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  args: {
    botName: string;
    conversationId: string;
    turnId: string;
    text: string;
    createdAtMs: number;
    slack: boolean;
  },
): Promise<number> {
  const message = toStoredThreadMessage({
    id: failureNoticeMessageId(args.turnId),
    role: "assistant",
    text: normalizeThreadText(args.text),
    createdAtMs: args.createdAtMs,
    author: { userName: args.botName, isBot: true },
    ...(args.slack ? { meta: { source: "slack" as const } } : undefined),
  });
  const idempotencyKey = `message:${message.messageId}`;
  await createSqlThreadEventStore(executor, state).append(args.conversationId, [
    ...(await compatReplyEvents(
      { executor, state },
      args.conversationId,
      args.turnId,
      [],
      args.botName,
      true,
    )),
    {
      idempotencyKey,
      createdAtMs: message.createdAtMs,
      data: {
        type: "message",
        messageId: message.messageId,
        role: message.role,
        text: message.text,
        ...(message.meta ? { meta: message.meta } : undefined),
      },
    },
  ]);
  const [row] = await executor
    .db()
    .select({ seq: juniorThreadEvents.seq })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.threadId, args.conversationId),
        eq(juniorThreadEvents.idempotencyKey, idempotencyKey),
      ),
    );
  if (!row) {
    throw new Error(`No failure notice for Turn ${args.turnId}`);
  }
  return row.seq;
}

export function compat__failureNoticeText(
  row: Pick<typeof juniorThreadEvents.$inferSelect, "type" | "payload">,
): string | undefined {
  return row.type === "message"
    ? failureNoticePayloadSchema.safeParse(row.payload).data?.text
    : undefined;
}

export async function compat__writeTurnEnded(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  message: TurnEndedMessage,
  botName: string,
  pendingReplies: "skip" | "retry" | "fail",
): Promise<void> {
  const turn = await findTurn({ executor }, message.turnId);
  const endedAt = turn?.endedAt;
  if (!turn || !endedAt || !turn.startedAt) {
    return;
  }
  const [pending] = await executor
    .db()
    .select({ id: juniorTurnOutbox.id })
    .from(juniorTurnOutbox)
    .where(
      and(
        eq(juniorTurnOutbox.turnId, turn.turnId),
        eq(juniorTurnOutbox.state, "pending"),
      ),
    )
    .limit(1);
  if (pending && pendingReplies === "skip") {
    return;
  }
  if (pending && pendingReplies === "retry") {
    throw new TurnRepliesPendingError(turn.turnId);
  }
  const { behavior } = await readTurnThread({ executor }, turn, {
    source: await findTurnRequesterSource({ executor }, turn),
  });
  const replies = behavior.gated
    ? []
    : await findTurnReplies({ executor }, turn.conversationId, turn.turnId);
  const settled = (
    await executor
      .db()
      .select({
        destination: juniorTurnOutbox.destination,
        eventSeq: juniorTurnOutbox.eventSeq,
        state: juniorTurnOutbox.state,
      })
      .from(juniorTurnOutbox)
      .where(eq(juniorTurnOutbox.turnId, turn.turnId))
  ).filter(
    (row) =>
      !threadDestinationSchema.safeParse(row.destination).success &&
      !watchDestinationSchema.safeParse(row.destination).success,
  );
  const skipped = settled.flatMap((row) =>
    row.state === "skipped" ? [row.eventSeq] : [],
  );
  const unrouted =
    (await findTurnDestination({ executor }, turn.turnId)) === null;
  const entries =
    turn.state === "completed"
      ? await loadTurnAgentHistoryEntries({ executor }, turn.turnId)
      : undefined;
  const history = entries?.map((entry) => entry.message);
  const answer = history && readTurnAnswer(history);
  const undeliveredRows = [
    ...(unrouted
      ? replies
      : replies.filter((row) => skipped.includes(row.seq))),
    ...(await findAnswerEvents({ executor }, turn.conversationId, skipped)),
  ];
  const undelivered = undeliveredRows.flatMap((row) => {
    const text = replyText(row) ?? runAnswerReplyText(row);
    return text
      ? [{ eventSeq: row.seq, text, createdAtMs: row.createdAt.getTime() }]
      : [];
  });
  // A web Lead has no outbox Destination. Only its accepted answer
  // becomes a Message. The call id and seq come from the same history.
  if (
    behavior.promptMode === "lead" &&
    !settled.length &&
    answer &&
    "reply" in answer
  ) {
    const call = entries?.find(
      ({ message }) =>
        message.role === "toolResult" &&
        message.toolCallId === answer.reply.toolCallId,
    );
    if (call)
      undelivered.push({
        eventSeq: call.seq,
        text: answer.reply.text,
        createdAtMs: endedAt.getTime(),
      });
  }
  const replied =
    replies.length > 0 ||
    undelivered.length > 0 ||
    settled.some((row) => row.state === "sent" || row.state === "skipped");
  const blocked = answer !== undefined && "blocked" in answer;
  const replyFailure = await findReplyFailure({ executor }, turn);
  const liveWatch =
    turn.state === "completed" &&
    (await listWatches({ state }, { conversationId: turn.conversationId }))
      .length > 0;
  const end = compatEndEvent(
    turn,
    endedAt.getTime(),
    replied,
    blocked,
    replyFailure,
  );
  const notice =
    turn.state === "failed" &&
    (await compat__hasFailureNotice({ executor }, turn));
  await executor.transaction(async () => {
    await createSqlThreadEventStore(executor, state).append(
      turn.conversationId,
      [
        ...(await compatReplyEvents(
          { executor, state },
          turn.conversationId,
          turn.turnId,
          undelivered,
          botName,
          turn.state === "completed" && !replyFailure,
        )),
        ...(notice
          ? [handledEvent(failureNoticeMessageId(turn.turnId), Date.now())]
          : []),
        end,
      ],
      compatEndStatus(end, {
        awaitingAnswer:
          !blocked && history !== undefined && asksPerson(history),
        liveWatch,
      }),
    );
    if (behavior.promptMode === "lead") {
      if (turn.state !== "completed" || replyFailure) {
        await failTurnRequests(executor.db(), turn.conversationId, turn.turnId);
      } else if (history) {
        const reactions = await closeRequests(
          executor.db(),
          turn.conversationId,
          turn.turnId,
          {
            requests:
              answer && "reply" in answer ? answer.reply.requests : undefined,
            reactions: leadReactions(history),
          },
          endedAt.getTime(),
        );
        if (reactions.length)
          await createSqlThreadEventStore(executor, state).append(
            turn.conversationId,
            reactions,
          );
      }
    }
    await compat__recordCoreProgress(
      executor.db(),
      turn.conversationId,
      endedAt.getTime(),
    );
  });
}

function compatEndStatus(
  end: NewThreadEvent,
  facts: { awaitingAnswer: boolean; liveWatch: boolean },
): { status?: ThreadStatusWrite } {
  if (end.data.type !== "turn_completed") return {};
  const status = turnEndStatus({
    outcome: end.data.outcome,
    ...(facts.awaitingAnswer ? { awaitingAnswer: true } : undefined),
    ...(facts.liveWatch ? { liveWatch: true } : undefined),
  });
  return status ? { status: { status, endedTurnId: end.data.turnId } } : {};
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
  markInputs = false,
): Promise<NewThreadEvent[]> {
  if (replies.length === 0 && !markInputs) {
    return [];
  }
  const [inputs, requesterSource] = await Promise.all([
    findTurnInputs({ executor }, turnId),
    findTurnRequesterSource({ executor }, { turnId }),
  ]);
  const inputMessageIds = inputs.map(compat__personMessageId);
  const stored = await executor
    .db()
    .select({ key: juniorThreadEvents.idempotencyKey })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.threadId, threadId),
        inArray(
          juniorThreadEvents.idempotencyKey,
          inputMessageIds.map((id) => `message:${id}`),
        ),
      ),
    );
  const storedKeys = new Set(stored.map((row) => row.key));
  const handledAtMs = Date.now();
  const handled = (messageId: string) => handledEvent(messageId, handledAtMs);
  const events = createSqlThreadEventStore(executor, state);
  const cards = await mapBounded(replies, (reply) =>
    selectMessageCardRefs(
      { events, executor, state },
      threadId,
      reply.eventSeq,
    ),
  );
  return [
    ...inputMessageIds
      .filter((id) => storedKeys.has(`message:${id}`))
      .map(handled),
    ...replies.flatMap((reply, index) => {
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
          createdAtMs: message.createdAtMs,
          data: {
            type: "message" as const,
            messageId: message.messageId,
            role: message.role,
            text: message.text,
            ...(message.meta ? { meta: message.meta } : undefined),
          },
        },
        handled(message.messageId),
      ];
    }),
  ];
}

function handledEvent(messageId: string, createdAtMs: number): NewThreadEvent {
  return {
    idempotencyKey: `message:${messageId}:handled`,
    createdAtMs,
    data: { type: "message_handled", messageId },
  };
}

function compatEndEvent(
  turn: TurnRecord,
  endedAtMs: number,
  replied: boolean,
  blocked: boolean,
  replyFailure: Pick<ReplyFailure, "eventId"> | undefined,
): NewThreadEvent {
  const base = {
    idempotencyKey: turnTerminalKey(turn.turnId),
    createdAtMs: endedAtMs,
  };
  if (turn.state === "completed" && replyFailure) {
    const { eventId } = replyFailure;
    return {
      ...base,
      data: {
        type: "turn_failed",
        turnId: turn.turnId,
        failureCode: "delivery_failed",
        ...(eventId && SENTRY_EVENT_ID.test(eventId) ? { eventId } : undefined),
      },
    };
  }
  if (turn.state === "failed") {
    return {
      ...base,
      data: {
        type: "turn_failed",
        turnId: turn.turnId,
        ...compat__turnFailureLabels(turn),
        ...(turn.failureEventId && SENTRY_EVENT_ID.test(turn.failureEventId)
          ? { eventId: turn.failureEventId }
          : undefined),
      },
    };
  }
  return {
    ...base,
    data: {
      type: "turn_completed",
      turnId: turn.turnId,
      outcome:
        turn.state === "cancelled"
          ? "cancelled"
          : blocked
            ? "blocked"
            : replied
              ? "success"
              : "no_reply",
    },
  };
}

export async function compat__hasWrittenTurnEnd(
  { executor }: Pick<EngineContext, "executor">,
  turn: Pick<TurnRecord, "conversationId" | "turnId">,
): Promise<boolean> {
  const [row] = await executor
    .db()
    .select({ seq: juniorThreadEvents.seq })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.threadId, turn.conversationId),
        eq(juniorThreadEvents.idempotencyKey, turnTerminalKey(turn.turnId)),
      ),
    )
    .limit(1);
  return Boolean(row);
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
