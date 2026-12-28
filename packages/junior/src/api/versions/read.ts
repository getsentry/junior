import type { User } from "@sentry/junior-plugin-api";
import { eq, sql } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import {
  inboxItemsNeedingUserVersionQuery,
  threadWaitingItemsVersion,
} from "@/inbox-items/waiting";
import { juniorUsers } from "@/db/schema";
import { threadVersionsQuery } from "@/threads/detail-etag";
import { threadFeedVersionQuery } from "@/threads/list";
import { personalSpendVersionQuery } from "@/people/spend.query";
import type { Versions } from "../schema/versions";

function threadDetailsVersionQuery(
  db: JuniorDatabase,
  threadIds: readonly string[],
  viewerId: string,
) {
  if (threadIds.length === 0) {
    return sql<Record<string, string>>`'{}'::jsonb`;
  }
  const versions = threadVersionsQuery(db, threadIds, viewerId).as(
    "conversation_versions",
  );
  const byId = db
    .select({
      byId: sql`coalesce(jsonb_object_agg(${versions.threadId}, ${versions.version}), '{}'::jsonb)`,
    })
    .from(versions);
  return sql<Record<string, string>>`(${byId})`;
}

export async function readVersions(
  db: JuniorDatabase,
  viewer: User,
  options: { threadIds: readonly string[] },
): Promise<Versions> {
  const [row] = await db
    .select({
      threadDetails: threadDetailsVersionQuery(
        db,
        options.threadIds,
        viewer.id,
      ),
      threads: sql<string>`(${threadFeedVersionQuery(db, viewer.id, threadWaitingItemsVersion)})`,
      inboxItems: sql<string>`(${inboxItemsNeedingUserVersionQuery(db, viewer.id)})`,
      spend: sql<string>`(${personalSpendVersionQuery(db, viewer.email, Date.now())})`,
    })
    .from(juniorUsers)
    .where(eq(juniorUsers.id, viewer.id));
  if (!row) throw new Error("Viewer user row is missing");
  return row;
}
