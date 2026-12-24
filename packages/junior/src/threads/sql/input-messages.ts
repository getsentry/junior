import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { RecordInputsTaken } from "@/core/engine-context";
import type { JuniorSqlDatabase } from "@/db/db";
import { juniorThreadEvents, juniorThreads } from "@/db/schema";
import {
  nextDetailVersion,
  touchThreadDetail,
} from "@/db/thread-detail-version";
import { recordInputParticipants } from "./history";
import { refreshLastMessageAt } from "./last-message";
import { writeMessageLinks } from "./message-links";
import { ensureThreadRow } from "./thread-row";

export const recordThreadInputsTaken: RecordInputsTaken = async (
  { executor },
  { threadId, messageIds, firstOfTurn, actorIdentityId },
) => {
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
  if (!firstOfTurn) return;
  await recordInputParticipants(executor, threadId, messageIds);
  await setChildActor(executor, threadId, actorIdentityId);
  await touchThreadDetail(executor.db(), [threadId]);
};

async function setChildActor(
  executor: JuniorSqlDatabase,
  threadId: string,
  actorIdentityId: string | null,
): Promise<void> {
  if (!actorIdentityId) return;
  await executor
    .db()
    .update(juniorThreads)
    .set({ actorIdentityId, detailVersion: nextDetailVersion })
    .where(
      and(
        eq(juniorThreads.threadId, threadId),
        isNotNull(juniorThreads.parentThreadId),
        isNull(juniorThreads.actorIdentityId),
      ),
    );
}
