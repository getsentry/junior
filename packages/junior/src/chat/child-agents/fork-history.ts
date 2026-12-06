import type { AppContext } from "@/app/context-types";
import { and, eq, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { ConversationEvent } from "@/chat/conversations/history";
import { openConversationProjection } from "@/chat/conversations/projection";
import { projectConversationEvents } from "@/chat/pi/conversation-events";
import { withConversationEventLock } from "@/conversation-events/lock";
import { appendHistoryBase } from "@/core/history/base";
import { HISTORY_BASE_TYPE, type HistoryBase } from "@/core/history/items";
import { isAgentHistoryType } from "@/core/history/rows";
import { juniorConversationEvents } from "@/db/schema";

/** Instructions that a fork child reads with its first task. */
export const FORK_INSTRUCTIONS =
  "You are a fork of your parent agent. The messages before your first parent task are copied from the parent's conversation so you have its context. They are not your job: your job is the parent task below. Sandbox files, approvals, and credentials of the parent were not copied, and your sandbox is separate. Verify files in your own sandbox before you use them.";

/**
 * Find where a fork child's inherited history ends: the last row of the
 * parent's current History version before the spawn call, after which every
 * tool call has its result. A model request with an unanswered tool call
 * fails, and the parent can commit in the middle of a tool round.
 */
function forkHistoryBase(
  parentConversationId: string,
  events: readonly ConversationEvent[],
  parentToolCallId: string,
): HistoryBase | undefined {
  // Only a row that the parent stores can end it. Agent history below the
  // parent's own History base row is its source's.
  const ownFromSeq = Math.max(
    -1,
    ...events.flatMap((event) =>
      event.data.type === HISTORY_BASE_TYPE ? [event.seq] : [],
    ),
  );
  const pending = new Set<string>();
  let end: ConversationEvent | undefined;
  for (const event of events) {
    const { messages } = projectConversationEvents([event]);
    const startsFork = messages.some(
      (message) =>
        message.role === "assistant" &&
        message.content.some(
          (part) => part.type === "toolCall" && part.id === parentToolCallId,
        ),
    );
    if (startsFork) break;
    for (const message of messages) {
      if (message.role === "assistant") {
        for (const part of message.content) {
          if (part.type === "toolCall") pending.add(part.id);
        }
      } else if (message.role === "toolResult") {
        pending.delete(message.toolCallId);
      }
    }
    if (
      pending.size === 0 &&
      event.seq >= ownFromSeq &&
      (isAgentHistoryType(event.data.type) ||
        event.data.type === HISTORY_BASE_TYPE)
    ) {
      end = event;
    }
  }
  return end
    ? {
        sourceConversationId: parentConversationId,
        historyVersion: end.historyVersion,
        throughSeq: end.seq,
      }
    : undefined;
}

async function hasTurnStarted(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): Promise<boolean> {
  const [row] = await app.sql
    .db()
    .select({ seq: juniorConversationEvents.seq })
    .from(juniorConversationEvents)
    .where(
      and(
        eq(juniorConversationEvents.conversationId, conversationId),
        eq(juniorConversationEvents.type, "turn_started"),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * Store the History base of a fork child before its first Turn starts. A
 * child with agent history, such as on a retry, stores nothing. Nor does a
 * child whose Turn started: a parent `noReply` or `reportBlocked` in the
 * history would read as the Turn's own. Only a worker that committed fork
 * history after the Turn start leaves such a child.
 */
export async function commitForkHistory(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  args: {
    childConversationId: string;
    parentConversationId: string;
    parentToolCallId: string;
  },
): Promise<void> {
  const child = await openConversationProjection(app, {
    conversationId: args.childConversationId,
  });
  if (
    child.messages.length > 0 ||
    (await hasTurnStarted(app, args.childConversationId))
  ) {
    return;
  }
  const base = forkHistoryBase(
    args.parentConversationId,
    await app.stores.events.loadCurrentHistory(args.parentConversationId),
    args.parentToolCallId,
  );
  if (!base) {
    return;
  }
  await withConversationEventLock(app.sql, args.childConversationId, () =>
    appendHistoryBase(app.sql, args.childConversationId, base, Date.now()),
  );
}

// Fork children made before History bases copied the parent's history, with
// the parent's timestamps, after the input of their first Turn. So it is older
// than the child's first event, and the child's own history cannot be. The
// parent Conversation already shows and counts the inherited history.

/** True for agent history that an old fork child copied from its parent. */
export function legacyIsInheritedForkHistory(
  event: ConversationEvent,
  firstEvent: ConversationEvent | undefined,
): boolean {
  return (
    firstEvent !== undefined &&
    event.seq > firstEvent.seq &&
    event.createdAtMs < firstEvent.createdAtMs &&
    (event.data.type === "assistant_message" ||
      event.data.type === "tool_result")
  );
}

const firstRow = alias(juniorConversationEvents, "first_event");

/**
 * SQL filter for event rows that an old fork child did not copy from its
 * parent. Usage reports use it, so inherited model calls count only in the
 * parent. It reads only a lower seq, the Conversation's first event, so a
 * counted row never changes whether it counts.
 */
export function legacyNotInheritedByForkChild(): SQL {
  return sql`not coalesce(${juniorConversationEvents.createdAt} < (
    select ${firstRow.createdAt}
    from ${juniorConversationEvents} as ${sql.identifier("first_event")}
    where ${firstRow.conversationId} = ${juniorConversationEvents.conversationId}
      and ${firstRow.seq} < ${juniorConversationEvents.seq}
    order by ${firstRow.seq}
    limit 1
  ), false)`;
}
