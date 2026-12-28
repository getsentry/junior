import { sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { juniorThreadEvents } from "@/db/schema";
import type { ThreadEvent } from "@/threads/history";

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
    where ${firstRow.threadId} = ${juniorThreadEvents.threadId}
      and ${firstRow.seq} < ${juniorThreadEvents.seq}
    order by ${firstRow.seq}
    limit 1
  ), false)`;
}
