import { and, asc, desc, eq, inArray, lt, or, sql } from "drizzle-orm";
import { latestProgressStatus } from "@/chat/runtime/report-progress";
import { piMessageFromHistoryItem } from "@/core/history/items";
import { agentHistoryFromRow } from "@/core/history/rows";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreadEvents as events } from "@/db/schema";

export async function currentProgress(db: JuniorDatabase, working: string[]) {
  if (!working.length) return undefined;
  const latest = db
    .selectDistinctOn([events.threadId], {
      conversationId: events.threadId,
      seq: events.seq,
      type: events.type,
      at: events.createdAt,
    })
    .from(events)
    .where(
      and(
        inArray(events.threadId, working),
        or(
          eq(events.type, "turn_started"),
          and(
            eq(events.type, "tool_result"),
            sql`${events.payload}->>'toolName' = 'reportProgress'`,
            sql`${events.payload}->>'isError' is distinct from 'true'`,
          ),
        ),
      ),
    )
    .orderBy(asc(events.threadId), desc(events.seq))
    .as("latest");
  const [row] = await db
    .select({
      payload: events.payload,
      schemaVersion: events.schemaVersion,
      type: events.type,
    })
    .from(latest)
    .innerJoin(
      events,
      and(
        eq(events.threadId, latest.conversationId),
        eq(events.type, "assistant_message"),
        lt(events.seq, latest.seq),
      ),
    )
    .where(eq(latest.type, "tool_result"))
    .orderBy(desc(latest.at), desc(events.seq))
    .limit(1);
  if (!row) return undefined;
  const item = agentHistoryFromRow(row);
  if (item.type !== "assistant_message") return undefined;
  return latestProgressStatus([piMessageFromHistoryItem(item)])
    ?.text?.replace(/\s+/g, " ")
    .trim();
}
