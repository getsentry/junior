import type { AppContext } from "@/app/context-types";
import { and, asc, eq, inArray, lte, sql, type SQL } from "drizzle-orm";
import { nextDetailVersion } from "@/threads/sql/detail-version";
import { setThreadStatus } from "@/threads/sql/stored-status";
import { threadSubtree, threadSubtreeColumns } from "@/threads/sql/subtree";
import { withThreadEventLock } from "@/thread-events/lock";
import { juniorThreads } from "@/db/schema";

async function readHolds(app: Pick<AppContext, "sql">, conversationId: string) {
  const [row] = await app.sql
    .db()
    .select({
      automatedTurnLimitAt: juniorThreads.automatedTurnLimitAt,
      stoppedAt: juniorThreads.stoppedAt,
    })
    .from(juniorThreads)
    .where(eq(juniorThreads.conversationId, conversationId))
    .limit(1);
  return row;
}

export async function getThreadStoppedAtMs(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): Promise<number | undefined> {
  return (await readHolds(app, conversationId))?.stoppedAt?.getTime();
}

export async function getThreadHolds(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): Promise<{ stoppedAtMs: number | undefined; atTurnLimit: boolean }> {
  const row = await readHolds(app, conversationId);
  return {
    stoppedAtMs: row?.stoppedAt?.getTime(),
    atTurnLimit: Boolean(row?.automatedTurnLimitAt),
  };
}

export async function isHoldingAutomatedInput(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): Promise<boolean> {
  const row = await readHolds(app, conversationId);
  return Boolean(row?.stoppedAt || row?.automatedTurnLimitAt);
}

export async function setAutomatedTurnLimit(
  app: Pick<AppContext, "sql">,
  conversationId: string,
  at: Date | SQL,
): Promise<void> {
  await app.sql.transaction(async () => {
    const tx = app.sql.db();
    await tx
      .update(juniorThreads)
      .set({ automatedTurnLimitAt: at, detailVersion: nextDetailVersion })
      .where(eq(juniorThreads.conversationId, conversationId));
    await setThreadStatus(tx, [conversationId], {
      status: "needs_input",
    });
  });
}

export async function resumeThreadTree(
  app: Pick<AppContext, "sql">,
  conversationId: string,
  sentAtMs: number,
): Promise<void> {
  const subtree = sql`(select ${threadSubtreeColumns.conversationId} from ${threadSubtree([conversationId])})`;
  const executor = app.sql;
  await withThreadEventLock(executor, conversationId, () =>
    executor.transaction(async () => {
      const tx = executor.db();
      const rows = await tx
        .select({
          automatedTurnLimitAt: juniorThreads.automatedTurnLimitAt,
          conversationId: juniorThreads.conversationId,
          stoppedAt: juniorThreads.stoppedAt,
        })
        .from(juniorThreads)
        .where(inArray(juniorThreads.conversationId, subtree))
        .orderBy(asc(juniorThreads.conversationId))
        .for("update");
      const own = rows.find((row) => row.conversationId === conversationId);
      if (own?.automatedTurnLimitAt) {
        await tx
          .update(juniorThreads)
          .set({ automatedTurnLimitAt: null, detailVersion: nextDetailVersion })
          .where(eq(juniorThreads.conversationId, conversationId));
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
            inArray(juniorThreads.conversationId, subtree),
            lte(juniorThreads.stoppedAt, stoppedAt),
          ),
        )
        .returning({ conversationId: juniorThreads.conversationId });
      await setThreadStatus(
        tx,
        resumed.map((row) => row.conversationId),
        { status: "idle", replaces: "stopped" },
      );
    }),
  );
}
