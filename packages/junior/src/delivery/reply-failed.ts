// A reply that its Destination refused for good. Delivery records it as its
// own event, and sends the Turn's thread main's failure notice unless the
// refusal says not to. A Turn that still runs fails at its next step, as main
// stops a Turn whose post failed (src/chat/agent/index.ts:1011-1028).
import { and, eq, sql } from "drizzle-orm";
import type * as z from "zod";
import type { AppContext } from "@/app/context-types";
import {
  JUNIOR_NATIVE_EVENT_NAMESPACE,
  replyFailedContentSchema,
  replyFailedEvent,
} from "@/chat/conversations/structured-events";
import { buildTurnFailureResponse } from "@/chat/services/turn-failure-response";
import { createSqlConversationEventStore } from "@/chat/conversations/sql/history";
import { findTurnPlace } from "@/core/turn/inbox";
import { addOutboxRows } from "@/core/turn/outbox";
import { juniorConversationEvents } from "@/db/schema";
import type { HostEngineContext } from "@/turn-steps/engine-context";

type EventRow = typeof juniorConversationEvents.$inferSelect;

/** The `failureReason` of a Turn that failed after a reply was refused. */
export const REPLY_REFUSED_FAILURE_REASON = "reply_refused";

/** One recorded refusal of a Turn's reply. */
export type ReplyFailure = z.output<typeof replyFailedContentSchema>;

/**
 * Records that the Destination refused the reply at `replyEventSeq`, and adds
 * the notice's outbox row for the Turn's Destination when it notifies, as a
 * failed Turn's notice goes there. Call it in the transaction that marks the
 * reply's row failed.
 */
export async function recordReplyFailed(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  args: {
    conversationId: string;
    turnId: string;
    rowId: string;
    failure: ReplyFailure;
  },
): Promise<void> {
  const idempotencyKey = `reply_failed:${args.rowId}`;
  const { eventName, version } = replyFailedEvent;
  await createSqlConversationEventStore(executor, state).append(
    args.conversationId,
    [
      {
        idempotencyKey,
        createdAtMs: Date.now(),
        data: {
          type: "structured_event",
          namespace: JUNIOR_NATIVE_EVENT_NAMESPACE,
          name: eventName,
          version,
          turnId: args.turnId,
          content: replyFailedContentSchema.parse(args.failure),
        },
      },
    ],
  );
  if (!args.failure.notify || !args.failure.eventId) return;
  const place = await findTurnPlace({ executor }, args.turnId);
  if (!place) return;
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
  if (!row) throw new Error(`No reply failure for row ${args.rowId}`);
  await addOutboxRows({ executor }, args, [{ eventSeq: row.seq, ...place }]);
}

/** The failure notice that a reply failure's outbox row sends, if it is one. */
export function replyFailedNoticeText(
  app: Pick<AppContext, "config">,
  row: Pick<EventRow, "type" | "payload">,
): string | undefined {
  const failure = readReplyFailure(row);
  return failure?.notify && failure.eventId
    ? buildTurnFailureResponse(app, failure.eventId)
    : undefined;
}

/** The first recorded refusal of one of the Turn's replies, if any. */
export async function findReplyFailure(
  { executor }: Pick<HostEngineContext, "executor">,
  turn: { conversationId: string; turnId: string },
): Promise<ReplyFailure | undefined> {
  const rows = await executor
    .db()
    .select({
      type: juniorConversationEvents.type,
      payload: juniorConversationEvents.payload,
    })
    .from(juniorConversationEvents)
    .where(
      and(
        ...replyFailedConditions(turn.conversationId),
        eq(sql`${juniorConversationEvents.payload}->>'turnId'`, turn.turnId),
      ),
    )
    .orderBy(juniorConversationEvents.seq)
    .limit(1);
  return rows[0] ? readReplyFailure(rows[0]) : undefined;
}

/**
 * The seqs of the Conversation's replies that a Destination refused, which
 * later prompts leave out, as main never records a reply it did not post.
 */
export async function findRefusedReplySeqs(
  { executor }: Pick<HostEngineContext, "executor">,
  conversationId: string,
): Promise<Set<number>> {
  const rows = await executor
    .db()
    .select({
      type: juniorConversationEvents.type,
      payload: juniorConversationEvents.payload,
    })
    .from(juniorConversationEvents)
    .where(and(...replyFailedConditions(conversationId)));
  return new Set(
    rows.flatMap((row) => {
      const failure = readReplyFailure(row);
      return failure ? [failure.replyEventSeq] : [];
    }),
  );
}

function replyFailedConditions(conversationId: string) {
  return [
    eq(juniorConversationEvents.conversationId, conversationId),
    eq(juniorConversationEvents.type, "structured_event"),
    eq(
      sql`${juniorConversationEvents.payload}->>'namespace'`,
      JUNIOR_NATIVE_EVENT_NAMESPACE,
    ),
    eq(
      sql`${juniorConversationEvents.payload}->>'name'`,
      replyFailedEvent.eventName,
    ),
  ];
}

function readReplyFailure(
  row: Pick<EventRow, "type" | "payload">,
): ReplyFailure | undefined {
  const { payload } = row;
  if (
    row.type !== "structured_event" ||
    payload["namespace"] !== JUNIOR_NATIVE_EVENT_NAMESPACE ||
    payload["name"] !== replyFailedEvent.eventName ||
    payload["version"] !== replyFailedEvent.version
  ) {
    return undefined;
  }
  return replyFailedContentSchema.parse(payload["content"]);
}
