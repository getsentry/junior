import type { AppContext } from "@/app/context-types";
import { and, desc, eq, inArray, max, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { ThreadEvent } from "@/threads/history";
import { withThreadEventLock } from "@/thread-events/lock";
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
import { juniorThreadEvents } from "@/db/schema";

export const FORK_INSTRUCTIONS =
  "You are a fork of your parent agent. The messages before your first parent task are copied from the parent's conversation so you have its context. They are not your job: your job is the parent task below. Sandbox files, approvals, and credentials of the parent were not copied, and your sandbox is separate. Verify files in your own sandbox before you use them.";

const PARENT_CALL_RESULT =
  "Your parent made this call, and its result goes to your parent.";

const FORK_END_TYPES = [
  ...AGENT_HISTORY_ITEM_TYPES,
  ...HISTORY_REPLACEMENT_TYPES,
  HISTORY_BASE_TYPE,
];

type EventRow = typeof juniorThreadEvents.$inferSelect;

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

async function forkHistoryBase(
  app: Pick<AppContext, "sql">,
  parentConversationId: string,
  parentToolCallId: string,
): Promise<HistoryBase> {
  const e = juniorThreadEvents;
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
  await withThreadEventLock(app.sql, args.childConversationId, () =>
    appendHistoryBase(app.sql, args.childConversationId, base, Date.now()),
  );
}

export function legacyIsInheritedForkHistory(
  event: ThreadEvent,
  firstEvent: ThreadEvent | undefined,
): boolean {
  return (
    firstEvent !== undefined &&
    event.seq > firstEvent.seq &&
    event.createdAtMs < firstEvent.createdAtMs &&
    (event.data.type === "assistant_message" ||
      event.data.type === "tool_result")
  );
}

const firstRow = alias(juniorThreadEvents, "first_event");

export function legacyNotInheritedByForkChild(): SQL {
  return sql`not coalesce(${juniorThreadEvents.createdAt} < (
    select ${firstRow.createdAt}
    from ${juniorThreadEvents} as ${sql.identifier("first_event")}
    where ${firstRow.conversationId} = ${juniorThreadEvents.conversationId}
      and ${firstRow.seq} < ${juniorThreadEvents.seq}
    order by ${firstRow.seq}
    limit 1
  ), false)`;
}
