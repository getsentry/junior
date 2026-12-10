import type { AppContext } from "@/app/context-types";
import { and, desc, eq, inArray, max, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { ConversationEvent } from "@/conversations/history";
import { withConversationEventLock } from "@/conversation-events/lock";
import { appendHistoryBase } from "@/core/history/base";
import {
  AGENT_HISTORY_ITEM_TYPES,
  HISTORY_BASE_TYPE,
  HISTORY_REPLACEMENT_TYPES,
  isHistoryReplacement,
  piMessageFromHistoryItem,
  type HistoryBase,
} from "@/core/history/items";
import { agentHistoryFromRow } from "@/core/history/rows";
import { juniorConversationEvents } from "@/db/schema";

/** Instructions that a fork child reads with its first task. */
export const FORK_INSTRUCTIONS =
  "You are a fork of your parent agent. The messages before your first parent task are copied from the parent's conversation so you have its context. They are not your job: your job is the parent task below. Sandbox files, approvals, and credentials of the parent were not copied, and your sandbox is separate. Verify files in your own sandbox before you use them.";

// What a fork child reads as the result of each tool call in the parent's
// message that started it, its own startAgent call too.
const PARENT_CALL_RESULT =
  "Your parent made this call, and its result goes to your parent.";

const FORK_END_TYPES = [
  ...AGENT_HISTORY_ITEM_TYPES,
  ...HISTORY_REPLACEMENT_TYPES,
  HISTORY_BASE_TYPE,
];

type EventRow = typeof juniorConversationEvents.$inferSelect;

function toolCalls(row: EventRow): { id: string; name: string }[] {
  const data = agentHistoryFromRow(row);
  if (isHistoryReplacement(data)) return [];
  const message = piMessageFromHistoryItem(data);
  return message.role === "assistant"
    ? message.content.flatMap((part) =>
        part.type === "toolCall" ? [{ id: part.id, name: part.name }] : [],
      )
    : [];
}

/**
 * The fork point of a spawn: the parent's history through the assistant
 * message with the call, as the calling model request read it. Core stores
 * that message before its tool batch runs. Main stores a step only after
 * it, so on main the fork ends at the parent's last row.
 */
async function forkHistoryBase(
  app: Pick<AppContext, "sql">,
  parentConversationId: string,
  parentToolCallId: string,
): Promise<HistoryBase> {
  const e = juniorConversationEvents;
  const db = app.sql.db();
  const inCurrentVersion = and(
    eq(e.conversationId, parentConversationId),
    eq(
      e.historyVersion,
      db
        .select({ historyVersion: max(e.historyVersion) })
        .from(e)
        .where(eq(e.conversationId, parentConversationId)),
    ),
  );
  const [lastCall] = await db
    .select()
    .from(e)
    .where(and(inCurrentVersion, eq(e.type, "assistant_message")))
    .orderBy(desc(e.seq))
    .limit(1);
  const calls = lastCall ? toolCalls(lastCall) : [];
  if (lastCall && calls.map((call) => call.id).includes(parentToolCallId)) {
    return {
      sourceConversationId: parentConversationId,
      historyVersion: lastCall.historyVersion,
      throughSeq: lastCall.seq,
      toolResults: calls.map((call) => ({
        toolCallId: call.id,
        toolName: call.name,
        text: PARENT_CALL_RESULT,
      })),
    };
  }
  const [end] = await db
    .select()
    .from(e)
    .where(and(inCurrentVersion, inArray(e.type, FORK_END_TYPES)))
    .orderBy(desc(e.seq))
    .limit(1);
  if (!end) {
    throw new Error(`Parent ${parentConversationId} has no history to fork`);
  }
  return {
    sourceConversationId: parentConversationId,
    historyVersion: end.historyVersion,
    throughSeq: end.seq,
  };
}

/**
 * Store the History base of a new fork child, from the parent's history at
 * the spawn call. Call it in the spawn's transaction, while the parent's Turn
 * runs the call: no compaction can change the parent's history then, and the
 * child has no events yet.
 */
export async function commitForkHistory(
  app: Pick<AppContext, "sql">,
  args: {
    childConversationId: string;
    parentConversationId: string;
    parentToolCallId: string;
  },
): Promise<void> {
  const base = await forkHistoryBase(
    app,
    args.parentConversationId,
    args.parentToolCallId,
  );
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
