import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { nextDetailVersion } from "@/threads/sql/detail-version";
import { threadWorkOpen } from "@/threads/sql/status";
import { setThreadStatus } from "@/threads/sql/stored-status";
import { juniorThreads, juniorTurns } from "@/db/schema";

export async function markHeldMessage(
  app: Pick<AppContext, "sql">,
  threadId: string,
): Promise<void> {
  const db = app.sql.db();
  const thread = juniorThreads;
  const marked = await db
    .update(thread)
    .set({
      passiveHeldAt: sql`coalesce(${thread.passiveHeldAt}, now())`,
      detailVersion: nextDetailVersion,
    })
    .where(
      and(
        eq(thread.threadId, threadId),
        sql`not exists (select 1 from ${juniorTurns} where ${and(
          eq(juniorTurns.threadId, thread.threadId),
          inArray(juniorTurns.state, ["queued", "running"]),
        )})`,
      ),
    )
    .returning({ threadId: thread.threadId });
  await setThreadStatus(
    db,
    marked.map((row) => row.threadId),
    { status: "working" },
  );
}

export async function clearHeldMessages(
  app: Pick<AppContext, "sql">,
  threadId: string,
): Promise<void> {
  const db = app.sql.db();
  const thread = juniorThreads;
  const cleared = await db
    .update(thread)
    .set({ passiveHeldAt: null, detailVersion: nextDetailVersion })
    .where(and(eq(thread.threadId, threadId), isNotNull(thread.passiveHeldAt)))
    .returning({ threadId: thread.threadId });
  if (cleared.length === 0) return;
  if (await threadWorkOpen(db, threadId)) return;
  await setThreadStatus(db, [threadId], {
    status: "idle",
    replaces: "working",
  });
}
