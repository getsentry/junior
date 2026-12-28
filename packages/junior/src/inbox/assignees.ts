import { and, eq, isNull, sql } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorAutomations,
  juniorThreadParticipants,
  juniorThreads,
  juniorIdentities,
} from "@/db/schema";

export async function activeParticipantUserIds(
  db: JuniorDatabase,
  threadId: string,
): Promise<string[]> {
  const rows = await db
    .select({ userId: juniorThreadParticipants.userId })
    .from(juniorThreadParticipants)
    .innerJoin(
      juniorThreads,
      eq(
        juniorThreadParticipants.rootThreadId,
        sql`coalesce(${juniorThreads.rootThreadId}, ${juniorThreads.threadId})`,
      ),
    )
    .where(
      and(
        eq(juniorThreads.threadId, threadId),
        isNull(juniorThreadParticipants.leftAt),
      ),
    );
  return rows.map((row) => row.userId);
}

export async function automationCreatorUserId(
  db: JuniorDatabase,
  automationId: string,
): Promise<string | undefined> {
  const [row] = await db
    .select({ userId: juniorIdentities.userId })
    .from(juniorAutomations)
    .innerJoin(
      juniorIdentities,
      eq(juniorIdentities.id, juniorAutomations.creatorIdentityId),
    )
    .where(eq(juniorAutomations.id, automationId))
    .limit(1);
  return row?.userId ?? undefined;
}
