import { and, eq, sql } from "drizzle-orm";
import type * as z from "zod";
import type { AppContext } from "@/app/context-types";
import {
  JUNIOR_NATIVE_EVENT_NAMESPACE,
  replyFailedContentSchema,
  replyFailedEvent,
} from "@/threads/structured-events";
import { buildTurnFailureResponse } from "@/chat/services/turn-failure-response";
import { createSqlThreadEventStore } from "@/threads/sql/history";
import { findTurnPlace } from "@/core/turn/inbox";
import { addOutboxRows } from "@/core/turn/outbox";
import { juniorThreadEvents } from "@/db/schema";
import type { HostEngineContext } from "@/turn-steps/engine-context";

type EventRow = typeof juniorThreadEvents.$inferSelect;

export const REPLY_REFUSED_FAILURE_REASON = "reply_refused";

export type ReplyFailure = z.output<typeof replyFailedContentSchema>;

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
  await createSqlThreadEventStore(executor, state).append(args.conversationId, [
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
  ]);
  if (!args.failure.notify || !args.failure.eventId) return;
  const place = await findTurnPlace({ executor }, args.turnId);
  if (!place) return;
  const [row] = await executor
    .db()
    .select({ seq: juniorThreadEvents.seq })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.conversationId, args.conversationId),
        eq(juniorThreadEvents.idempotencyKey, idempotencyKey),
      ),
    );
  if (!row) throw new Error(`No reply failure for row ${args.rowId}`);
  await addOutboxRows({ executor }, args, [{ eventSeq: row.seq, ...place }]);
}

export function replyFailedNoticeText(
  app: Pick<AppContext, "config">,
  row: Pick<EventRow, "type" | "payload">,
): string | undefined {
  const failure = readReplyFailure(row);
  return failure?.notify && failure.eventId
    ? buildTurnFailureResponse(app, failure.eventId)
    : undefined;
}

export async function findReplyFailure(
  { executor }: Pick<HostEngineContext, "executor">,
  turn: { conversationId: string; turnId: string },
): Promise<ReplyFailure | undefined> {
  const rows = await executor
    .db()
    .select({
      type: juniorThreadEvents.type,
      payload: juniorThreadEvents.payload,
    })
    .from(juniorThreadEvents)
    .where(
      and(
        ...replyFailedConditions(turn.conversationId),
        eq(sql`${juniorThreadEvents.payload}->>'turnId'`, turn.turnId),
      ),
    )
    .orderBy(juniorThreadEvents.seq)
    .limit(1);
  return rows[0] ? readReplyFailure(rows[0]) : undefined;
}

export async function findRefusedReplySeqs(
  { executor }: Pick<HostEngineContext, "executor">,
  conversationId: string,
): Promise<Set<number>> {
  const rows = await executor
    .db()
    .select({
      type: juniorThreadEvents.type,
      payload: juniorThreadEvents.payload,
    })
    .from(juniorThreadEvents)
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
    eq(juniorThreadEvents.conversationId, conversationId),
    eq(juniorThreadEvents.type, "structured_event"),
    eq(
      sql`${juniorThreadEvents.payload}->>'namespace'`,
      JUNIOR_NATIVE_EVENT_NAMESPACE,
    ),
    eq(sql`${juniorThreadEvents.payload}->>'name'`, replyFailedEvent.eventName),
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
