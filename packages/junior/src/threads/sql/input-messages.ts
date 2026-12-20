import { and, eq, inArray, sql } from "drizzle-orm";
import type { JuniorSqlDatabase } from "@/db/db";
import { juniorThreadEvents } from "@/db/schema";
import { refreshLastMessageAt } from "./last-message";
import { writeMessageLinks } from "./message-links";
import { ensureThreadRow } from "./thread-row";

export async function projectInputMessages(
  executor: JuniorSqlDatabase,
  threadId: string,
  messageIds: readonly string[],
): Promise<void> {
  if (messageIds.length === 0) return;
  const rows = await executor
    .db()
    .select()
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.threadId, threadId),
        eq(juniorThreadEvents.type, "message"),
        inArray(sql<string>`${juniorThreadEvents.payload}->>'messageId'`, [
          ...messageIds,
        ]),
      ),
    );
  if (rows.length === 0) return;
  await ensureThreadRow(
    executor,
    threadId,
    Math.max(...rows.map((row) => row.createdAt.getTime())),
  );
  await writeMessageLinks(executor, threadId, rows);
  await refreshLastMessageAt(executor, threadId);
}
