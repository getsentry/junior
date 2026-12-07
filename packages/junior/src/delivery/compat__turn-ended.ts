// Compat: exists only so main's readers keep working; delete it once they
// read `junior_turns`. Core writes only agent history, but the dashboard,
// status, ACP and the eval fixture read the visible messages and Turn
// lifecycle events. This writes them for a core Turn's replies and end, with
// main's shapes and idempotency keys, as `commitAcceptedReply` does.
import type { AppContext } from "@/app/context-types";
import { destinationSchema, type Destination } from "@sentry/junior-plugin-api";
import { and, eq, inArray } from "drizzle-orm";
import * as z from "zod";
import type {
  ConversationEvent,
  NewConversationEvent,
} from "@/chat/conversations/history";
import { toStoredConversationMessage } from "@/chat/conversations/messages";
import { selectMessageCardRefs } from "@/chat/conversations/pending-cards";
import { conversationTakesDestination } from "@/chat/conversations/destination-rule";
import { claimProviderConversation } from "@/chat/conversations/sql/bindings";
import { compat__recordCoreProgress } from "@/chat/conversations/sql/compat__core-work";
import { createSqlConversationEventStore } from "@/chat/conversations/sql/history";
import { createSqlStore } from "@/chat/conversations/sql/store";
import { startLocationThread } from "@/chat/conversations/sql/location";
import {
  turnEndStatus,
  type ConversationStatusWrite,
} from "@/chat/conversations/sql/stored-status";
import { turnTerminalKey } from "@/chat/conversations/turn-lifecycle";
import { listWatches } from "@/chat/events/store";
import { readTurnAnswer } from "@/chat/turn-answer";
import { loadTurnAgentHistory } from "@/core/history/read";
import { mapBounded } from "@/chat/fan-out";
import { normalizeConversationText } from "@/chat/services/conversation-memory";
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
import { juniorConversationEvents, juniorTurnOutbox } from "@/db/schema";
import {
  conversationDestinationSchema,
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
import { readTurnConversation } from "@/turn-steps/turn-behavior";

type Executor = Pick<EngineContext, "executor">;

// Main's `turn_failed` takes only a Sentry event id. Core stores any id, and
// one that main rejects must not keep the Turn-ended message failing.
const SENTRY_EVENT_ID = /^[a-f0-9]{32}$/i;

/** One reply of a core Turn, as main's visible message records it. */
type CompatReply = {
  eventSeq: number;
  text: string;
  createdAtMs: number;
  destination?: Destination;
  providerMessageId?: string;
};

/**
 * Compat: once every outbox row of a reply event is settled, writes main's
 * one visible `message` for it and the `message_handled` events. As main, its
 * `slackTs` is the last post in the Turn's answer order. Call it in the
 * transaction that settles a row.
 */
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
  await createSqlConversationEventStore(executor, state).append(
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

/**
 * Compat: writes main's `message` for each reply that an open Turn with no
 * Destination stored so far, as main commits each tool-free message while
 * its Turn runs (chat/task-execution/conversation-turn.ts:536-584). The
 * dashboard and ACP's `readTurn` then show it before the Turn ends. The
 * Turn-ended message writes the rest; written ones are skipped by key.
 */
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
  // As main, a gated Turn keeps only its `reply`, which its end writes.
  const { behavior } = await readTurnConversation({ executor }, turn, {
    source: await findTurnRequesterSource({ executor }, turn),
  });
  if (behavior.gated) {
    return;
  }
  await createSqlConversationEventStore(executor, state).append(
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

/**
 * Compat: after the sender posted a reply that started a Slack thread, claims
 * the thread for the Conversation, so replies there reach it. As main, only
 * a thread at the Conversation's Destination: ingress refuses a reply in one
 * elsewhere, such as an Automation creator's DM, so it starts its own
 * Conversation there.
 */
export async function compat__bindReplyThread(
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
    !conversationTakesDestination(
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
  // A reply into a thread that another Conversation started leaves it there.
  if (await claimProviderConversation(executor, binding)) {
    await startLocationThread(executor, binding);
  }
}

// Main's id of a failed Turn's notice message. One per Turn, so a retried
// Turn-ended message writes it once.
const failureNoticeMessageId = (turnId: string) =>
  `${turnId}:assistant:failure`;

/**
 * Compat: whether a Message is a failed Turn's notice. Main's Slack fallback
 * post for a run that failed before the model stores none, so a thread
 * context leaves the notice out, as main's does.
 */
export const compat__isFailureNoticeMessageId = (messageId: string) =>
  messageId.endsWith(":assistant:failure");

const failureNoticePayloadSchema = z.object({
  messageId: z.string().endsWith(":assistant:failure"),
  role: z.literal("assistant"),
  text: z.string().min(1),
});

/** Compat: whether a failed Turn's notice and its outbox row are written. */
export async function compat__hasFailureNotice(
  { executor }: Pick<EngineContext, "executor">,
  turn: { conversationId: string; turnId: string },
): Promise<boolean> {
  const [row] = await executor
    .db()
    .select({ seq: juniorConversationEvents.seq })
    .from(juniorConversationEvents)
    .where(
      and(
        eq(juniorConversationEvents.conversationId, turn.conversationId),
        eq(
          juniorConversationEvents.idempotencyKey,
          `message:${failureNoticeMessageId(turn.turnId)}`,
        ),
      ),
    );
  return row !== undefined;
}

/**
 * Compat: writes a failed Turn's notice as main's visible assistant message,
 * which main writes for a failed Turn whether or not it posts the notice.
 * The message also carries the text that the notice's outbox row sends, so
 * it stays until the notice gets its own event. Returns its event seq.
 */
export async function compat__writeFailureNotice(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  args: {
    botName: string;
    conversationId: string;
    turnId: string;
    text: string;
    createdAtMs: number;
    /** The notice goes to a Slack Destination. */
    slack: boolean;
  },
): Promise<number> {
  const message = toStoredConversationMessage({
    id: failureNoticeMessageId(args.turnId),
    role: "assistant",
    text: normalizeConversationText(args.text),
    createdAtMs: args.createdAtMs,
    author: { userName: args.botName, isBot: true },
    ...(args.slack ? { meta: { source: "slack" as const } } : undefined),
  });
  const idempotencyKey = `message:${message.messageId}`;
  await createSqlConversationEventStore(executor, state).append(
    args.conversationId,
    [
      // As main, the notice is the Turn's reply, so the inputs are handled
      // before it (chat/services/conversation-memory.ts:146-182).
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
    ],
  );
  const [row] = await executor
    .db()
    .select({ seq: juniorConversationEvents.seq })
    .from(juniorConversationEvents)
    .where(
      and(
        eq(juniorConversationEvents.conversationId, args.conversationId),
        eq(juniorConversationEvents.idempotencyKey, idempotencyKey),
      ),
    );
  if (!row) {
    throw new Error(`No failure notice for Turn ${args.turnId}`);
  }
  return row.seq;
}

/** The text of a failure notice's message event, or undefined for any other. */
export function compat__failureNoticeText(
  row: Pick<typeof juniorConversationEvents.$inferSelect, "type" | "payload">,
): string | undefined {
  return row.type === "message"
    ? failureNoticePayloadSchema.safeParse(row.payload).data?.text
    : undefined;
}

/**
 * Compat: writes the end event of an ended Turn. A Turn with no Destination
 * gets its reply messages here, before the end. With a reply pending, `skip`
 * leaves the end to delivery, `retry` throws, and `fail` ends it failed to
 * deliver, as main does (chat/providers/slack/turn.ts:900-912).
 */
export async function compat__writeTurnEnded(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  message: TurnEndedMessage,
  botName: string,
  pendingReplies: "skip" | "retry" | "fail",
): Promise<void> {
  const turn = await findTurn({ executor }, message.turnId);
  const endedAt = turn?.endedAt;
  // A Turn that never ran has no `turn_started`, so it gets no end either.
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
  // As main, a gated Turn keeps only its `reply`, so its text stops are no
  // Messages (automations/dispatch-result.ts:finishedRunReply).
  const { behavior } = await readTurnConversation({ executor }, turn, {
    source: await findTurnRequesterSource({ executor }, turn),
  });
  const replies = behavior.gated
    ? []
    : await findTurnReplies({ executor }, turn.conversationId, turn.turnId);
  // An agent update's rows, to a parent or a Watch, are no replies.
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
      !conversationDestinationSchema.safeParse(row.destination).success &&
      !watchDestinationSchema.safeParse(row.destination).success,
  );
  // As main, a reply that a detached Conversation skipped stays in the
  // transcript, like a reply that has no Destination. An Automation run's
  // `reply` is one of them.
  const skipped = settled.flatMap((row) =>
    row.state === "skipped" ? [row.eventSeq] : [],
  );
  const unrouted =
    (await findTurnDestination({ executor }, turn.turnId)) === null;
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
  // As main, a run that posted its `reply` succeeded.
  const replied =
    replies.length > 0 ||
    settled.some((row) => row.state === "sent" || row.state === "skipped");
  // As main, a Turn that ends on `reportBlocked` ends as blocked
  // (chat/task-execution/conversation-turn.ts:833).
  const history =
    turn.state === "completed"
      ? await loadTurnAgentHistory({ executor }, turn.turnId)
      : undefined;
  const answer = history && readTurnAnswer(history);
  const blocked = answer !== undefined && "blocked" in answer;
  // Only the `fail` try gets here with a row pending. Its replies that gave
  // up recorded their failure (abandon-replies.ts), and a row still pending
  // is an agent update's, which is no reply.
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
  // As main, a failed Turn's notice is its reply, so it is handled.
  const notice =
    turn.state === "failed" &&
    (await compat__hasFailureNotice({ executor }, turn));
  await executor.transaction(async () => {
    await createSqlConversationEventStore(executor, state).append(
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
    await compat__recordCoreProgress(
      executor.db(),
      turn.conversationId,
      endedAt.getTime(),
    );
  });
}

// As main's `finishTurn` (chat/runtime/turn-execution.ts), the status that a
// completed Turn sets knows what only the Turn knows: an open question, or
// a live Watch that will start more work.
function compatEndStatus(
  end: NewConversationEvent,
  facts: { awaitingAnswer: boolean; liveWatch: boolean },
): { status?: ConversationStatusWrite } {
  if (end.data.type !== "turn_completed") return {};
  const status = turnEndStatus({
    outcome: end.data.outcome,
    ...(facts.awaitingAnswer ? { awaitingAnswer: true } : undefined),
    ...(facts.liveWatch ? { liveWatch: true } : undefined),
  });
  return status ? { status: { status, endedTurnId: end.data.turnId } } : {};
}

// The `reply` answer events among a Turn's skipped outbox rows.
async function findAnswerEvents(
  { executor }: Executor,
  conversationId: string,
  seqs: number[],
) {
  if (seqs.length === 0) {
    return [];
  }
  const rows = await executor
    .db()
    .select()
    .from(juniorConversationEvents)
    .where(
      and(
        eq(juniorConversationEvents.conversationId, conversationId),
        inArray(juniorConversationEvents.seq, seqs),
      ),
    );
  return rows.filter((row) => runAnswerReplyText(row) !== undefined);
}

/**
 * Main's events for delivered replies, in main's order: `message_handled` for
 * the Turn's stored input messages, then each reply's `message` and its
 * `message_handled`. `markInputs` marks the inputs of a Turn with no reply,
 * as main does (chat/runtime/delivered-turn-state.ts:17-20).
 */
async function compatReplyEvents(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  conversationId: string,
  turnId: string,
  replies: CompatReply[],
  botName: string,
  markInputs = false,
): Promise<NewConversationEvent[]> {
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
    .select({ key: juniorConversationEvents.idempotencyKey })
    .from(juniorConversationEvents)
    .where(
      and(
        eq(juniorConversationEvents.conversationId, conversationId),
        inArray(
          juniorConversationEvents.idempotencyKey,
          inputMessageIds.map((id) => `message:${id}`),
        ),
      ),
    );
  const storedKeys = new Set(stored.map((row) => row.key));
  const handledAtMs = Date.now();
  const handled = (messageId: string) => handledEvent(messageId, handledAtMs);
  // As main's Message, a reply keeps the references of the cards it carries.
  const events = createSqlConversationEventStore(executor, state);
  const cards = await mapBounded(replies, (reply) =>
    selectMessageCardRefs(
      { events, executor, state },
      conversationId,
      reply.eventSeq,
    ),
  );
  return [
    // A `message_handled` before its `message` breaks main's projection.
    ...inputMessageIds
      .filter((id) => storedKeys.has(`message:${id}`))
      .map(handled),
    ...replies.flatMap((reply, index) => {
      const objectCards = cards[index] ?? [];
      const meta = {
        ...(objectCards.length > 0 ? { objectCards } : undefined),
        // As main's reply: `slack` when Slack took it, else the web Turn's.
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
      const message = toStoredConversationMessage({
        id: compat__replyMessageId(turnId, reply.eventSeq),
        role: "assistant",
        text: normalizeConversationText(reply.text),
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

// Main's event that marks a visible message handled.
function handledEvent(
  messageId: string,
  createdAtMs: number,
): NewConversationEvent {
  return {
    idempotencyKey: `message:${messageId}:handled`,
    createdAtMs,
    data: { type: "message_handled", messageId },
  };
}

/**
 * Main's end event of an ended Turn, from its core state. As main fails the
 * Turn when Slack refuses its reply, a refused reply ends it failed.
 */
function compatEndEvent(
  turn: TurnRecord,
  endedAtMs: number,
  replied: boolean,
  blocked: boolean,
  replyFailure: Pick<ReplyFailure, "eventId"> | undefined,
): NewConversationEvent {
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
  // A stopped Turn and a superseded Turn both end as cancelled.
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

/**
 * Whether the Turn has main's end event. The work after a Turn reads main's
 * events of the Turn, so it waits for this.
 */
export async function compat__hasWrittenTurnEnd(
  { executor }: Pick<EngineContext, "executor">,
  turn: Pick<TurnRecord, "conversationId" | "turnId">,
): Promise<boolean> {
  const [row] = await executor
    .db()
    .select({ seq: juniorConversationEvents.seq })
    .from(juniorConversationEvents)
    .where(
      and(
        eq(juniorConversationEvents.conversationId, turn.conversationId),
        eq(
          juniorConversationEvents.idempotencyKey,
          turnTerminalKey(turn.turnId),
        ),
      ),
    )
    .limit(1);
  return Boolean(row);
}

// Compat: main's assistant message ids start with `<turnId>:assistant:`. A
// core reply's id ends with the seq of the agent message that it delivers.
function compat__replyMessageId(turnId: string, eventSeq: number): string {
  return `${turnId}:assistant:${eventSeq}`;
}

/**
 * Compat: the agent message that a core reply delivers, from the reply's
 * message id. Undefined for any other id, such as main's, whose agent
 * message has the key `message:<id>:agent`.
 */
export async function compat__loadReplyAgentMessage(
  app: Pick<AppContext, "sql" | "stores">,
  conversationId: string,
  messageId: string,
): Promise<ConversationEvent | undefined> {
  // Nine digits keep the seq within the integer column.
  const match = /^(.+):assistant:(\d{1,9})$/.exec(messageId);
  if (!match) return undefined;
  const [, turnId, seq] = match;
  const [row] = await app.sql
    .db()
    .select({ idempotencyKey: juniorConversationEvents.idempotencyKey })
    .from(juniorConversationEvents)
    .where(
      and(
        eq(juniorConversationEvents.conversationId, conversationId),
        eq(juniorConversationEvents.seq, Number(seq)),
        eq(juniorConversationEvents.type, "assistant_message"),
      ),
    );
  const key = row?.idempotencyKey;
  return key?.startsWith(turnEventKeyPrefix(turnId!))
    ? await app.stores.events.loadByIdempotencyKey(conversationId, key)
    : undefined;
}
