import type { User } from "@sentry/junior-plugin-api";
import { and, desc, eq, sql } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorThreadEvents,
  juniorThreadReadPositions,
  juniorIdentities,
} from "@/db/schema";
import type { ThreadReadPosition } from "./schema/read-position";
import { subqueries } from "@/db/subqueries";

export async function readThreadReadPosition(
  db: JuniorDatabase,
  viewer: Pick<User, "id">,
  threadId: string,
): Promise<ThreadReadPosition | undefined> {
  const [row] = await threadReadPositionQuery(db, viewer, threadId);
  return row;
}

export function threadReadPositionQuery(
  db: JuniorDatabase,
  viewer: Pick<User, "id">,
  threadId: string,
) {
  return db
    .select({
      lastReadSeq: sql<number>`greatest(${juniorThreadReadPositions.lastReadSeq}, (${latestViewerMessageSeq(viewer, threadId)}))`,
    })
    .from(juniorThreadReadPositions)
    .where(
      and(
        eq(juniorThreadReadPositions.userId, viewer.id),
        eq(juniorThreadReadPositions.threadId, threadId),
      ),
    )
    .limit(1);
}

function latestViewerMessageSeq(viewer: Pick<User, "id">, threadId: string) {
  const newestOwnMessage = subqueries
    .select({ seq: juniorThreadEvents.seq })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.threadId, threadId),
        eq(juniorThreadEvents.actorIdentityId, juniorIdentities.id),
        eq(juniorThreadEvents.type, "message"),
      ),
    )
    .orderBy(desc(juniorThreadEvents.seq))
    .limit(1);
  return subqueries
    .select({ seq: sql<number | null>`max((${newestOwnMessage}))` })
    .from(juniorIdentities)
    .where(eq(juniorIdentities.userId, viewer.id));
}
