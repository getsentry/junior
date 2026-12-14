// Compat: delete with main's mailbox. Main keeps a held Slack thread message
// as pending mailbox work, so the Conversation reads `working` until the
// reply decision (src/chat/task-execution/state.ts:1475-1486). Core holds it
// outside SQL (slack-passive-route.ts), where status readers cannot see it.
import { and, eq, inArray, sql } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { compat__coreWorkOpen } from "@/threads/sql/compat__core-work";
import { nextDetailVersion } from "@/threads/sql/detail-version";
import { mainExecutionIsActiveSql } from "@/threads/sql/status";
import { setThreadStatus } from "@/threads/sql/stored-status";
import { juniorThreads, juniorTurns } from "@/db/schema";

/**
 * Marks main's pending execution for a held message, as main's append does.
 * A queued or running core Turn already reads as work, so it is left as is.
 */
export async function compat__markHeldMessage(
  app: Pick<AppContext, "sql">,
  threadId: string,
): Promise<void> {
  const db = app.sql.db();
  const thread = juniorThreads;
  const marked = await db
    .update(thread)
    .set({ executionStatus: "pending", detailVersion: nextDetailVersion })
    .where(
      and(
        eq(thread.conversationId, threadId),
        sql`not ${mainExecutionIsActiveSql(thread)}`,
        sql`not exists (select 1 from ${juniorTurns} where ${and(
          eq(juniorTurns.conversationId, thread.conversationId),
          inArray(juniorTurns.state, ["queued", "running"]),
        )})`,
      ),
    )
    .returning({ conversationId: thread.conversationId });
  await setThreadStatus(
    db,
    marked.map((row) => row.conversationId),
    { status: "working" },
  );
}

/**
 * Ends the pending execution once no held message waits for its decision,
 * and sets `idle` over `working` unless core work is open, as main's
 * `endedWork` (src/threads/sql/store.ts).
 */
export async function compat__clearHeldMessages(
  app: Pick<AppContext, "sql">,
  threadId: string,
): Promise<void> {
  const db = app.sql.db();
  const thread = juniorThreads;
  const cleared = await db
    .update(thread)
    .set({ executionStatus: "idle", detailVersion: nextDetailVersion })
    .where(
      and(
        eq(thread.conversationId, threadId),
        eq(thread.executionStatus, "pending"),
      ),
    )
    .returning({ conversationId: thread.conversationId });
  if (cleared.length === 0) return;
  if (await compat__coreWorkOpen(db, threadId)) return;
  await setThreadStatus(db, [threadId], {
    status: "idle",
    replaces: "working",
  });
}
