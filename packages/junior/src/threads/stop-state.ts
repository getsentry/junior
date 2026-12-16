import type { AppContext } from "@/app/context-types";
import { and, asc, eq, inArray, lte, sql, type SQL } from "drizzle-orm";
import { nextDetailVersion } from "@/threads/sql/detail-version";
import { setThreadStatus } from "@/threads/sql/stored-status";
import { threadSubtree, threadSubtreeColumns } from "@/threads/sql/subtree";
import { withThreadEventLock } from "@/thread-events/lock";
import { isLead } from "./kind-behavior";
import { juniorThreads } from "@/db/schema";

async function readHolds(app: Pick<AppContext, "sql">, threadId: string) {
  const [row] = await app.sql
    .db()
    .select({
      kind: juniorThreads.kind,
      automatedTurnLimitAt: juniorThreads.automatedTurnLimitAt,
      stoppedAt: juniorThreads.stoppedAt,
    })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, threadId))
    .limit(1);
  return row;
}

export async function getThreadStoppedAtMs(
  app: Pick<AppContext, "sql">,
  threadId: string,
): Promise<number | undefined> {
  return (await readHolds(app, threadId))?.stoppedAt?.getTime();
}

export async function getThreadHolds(
  app: Pick<AppContext, "sql">,
  threadId: string,
): Promise<{
  stoppedAtMs: number | undefined;
  atTurnLimit: boolean;
  lead: boolean;
}> {
  const row = await readHolds(app, threadId);
  return {
    lead: isLead(row?.kind),
    stoppedAtMs: row?.stoppedAt?.getTime(),
    atTurnLimit: Boolean(row?.automatedTurnLimitAt),
  };
}

export async function isHoldingAutomatedInput(
  app: Pick<AppContext, "sql">,
  threadId: string,
): Promise<boolean> {
  const row = await readHolds(app, threadId);
  return Boolean(row?.stoppedAt || row?.automatedTurnLimitAt);
}

export async function setAutomatedTurnLimit(
  app: Pick<AppContext, "sql">,
  threadId: string,
  at: Date | SQL,
): Promise<void> {
  await app.sql.transaction(async () => {
    const tx = app.sql.db();
    await tx
      .update(juniorThreads)
      .set({ automatedTurnLimitAt: at, detailVersion: nextDetailVersion })
      .where(eq(juniorThreads.threadId, threadId));
    await setThreadStatus(tx, [threadId], {
      status: "needs_input",
    });
  });
}

export async function resumeThreadTree(
  app: Pick<AppContext, "sql">,
  threadId: string,
  sentAtMs: number,
): Promise<void> {
  const subtree = sql`(select ${threadSubtreeColumns.conversationId} from ${threadSubtree([threadId])})`;
  const executor = app.sql;
  await withThreadEventLock(executor, threadId, () =>
    executor.transaction(async () => {
      const tx = executor.db();
      const rows = await tx
        .select({
          automatedTurnLimitAt: juniorThreads.automatedTurnLimitAt,
          conversationId: juniorThreads.threadId,
          stoppedAt: juniorThreads.stoppedAt,
        })
        .from(juniorThreads)
        .where(inArray(juniorThreads.threadId, subtree))
        .orderBy(asc(juniorThreads.threadId))
        .for("update");
      const own = rows.find((row) => row.conversationId === threadId);
      if (own?.automatedTurnLimitAt) {
        await tx
          .update(juniorThreads)
          .set({ automatedTurnLimitAt: null, detailVersion: nextDetailVersion })
          .where(eq(juniorThreads.threadId, threadId));
      }
      const stoppedAt = own?.stoppedAt;
      if (!stoppedAt || sentAtMs <= stoppedAt.getTime()) {
        return;
      }
      const resumed = await tx
        .update(juniorThreads)
        .set({ stoppedAt: null, detailVersion: nextDetailVersion })
        .where(
          and(
            inArray(juniorThreads.threadId, subtree),
            lte(juniorThreads.stoppedAt, stoppedAt),
          ),
        )
        .returning({ conversationId: juniorThreads.threadId });
      await setThreadStatus(
        tx,
        resumed.map((row) => row.conversationId),
        { status: "idle", replaces: "stopped" },
      );
    }),
  );
}
