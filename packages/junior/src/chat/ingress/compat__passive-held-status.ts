import { and, eq, inArray, sql } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { compat__coreWorkOpen } from "@/threads/sql/compat__core-work";
import { nextDetailVersion } from "@/threads/sql/detail-version";
import { mainExecutionIsActiveSql } from "@/threads/sql/status";
import { setThreadStatus } from "@/threads/sql/stored-status";
import { juniorThreads, juniorTurns } from "@/db/schema";

export async function compat__markHeldMessage(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): Promise<void> {
  const db = app.sql.db();
  const conversation = juniorThreads;
  const marked = await db
    .update(conversation)
    .set({ executionStatus: "pending", detailVersion: nextDetailVersion })
    .where(
      and(
        eq(conversation.conversationId, conversationId),
        sql`not ${mainExecutionIsActiveSql(conversation)}`,
        sql`not exists (select 1 from ${juniorTurns} where ${and(
          eq(juniorTurns.conversationId, conversation.conversationId),
          inArray(juniorTurns.state, ["queued", "running"]),
        )})`,
      ),
    )
    .returning({ conversationId: conversation.conversationId });
  await setThreadStatus(
    db,
    marked.map((row) => row.conversationId),
    { status: "working" },
  );
}

export async function compat__clearHeldMessages(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): Promise<void> {
  const db = app.sql.db();
  const conversation = juniorThreads;
  const cleared = await db
    .update(conversation)
    .set({ executionStatus: "idle", detailVersion: nextDetailVersion })
    .where(
      and(
        eq(conversation.conversationId, conversationId),
        eq(conversation.executionStatus, "pending"),
      ),
    )
    .returning({ conversationId: conversation.conversationId });
  if (cleared.length === 0) return;
  if (await compat__coreWorkOpen(db, conversationId)) return;
  await setThreadStatus(db, [conversationId], {
    status: "idle",
    replaces: "working",
  });
}
