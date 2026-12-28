import { inArray } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorInboxItemAssignees, juniorInboxItemThreads } from "@/db/schema";

export type ItemLinks = [
  (typeof juniorInboxItemAssignees.$inferSelect)[],
  (typeof juniorInboxItemThreads.$inferSelect)[],
];

export async function readItemLinks(
  db: JuniorDatabase,
  ids: readonly string[],
): Promise<ItemLinks> {
  return await Promise.all([
    db
      .select()
      .from(juniorInboxItemAssignees)
      .where(inArray(juniorInboxItemAssignees.itemId, [...ids])),
    db
      .select()
      .from(juniorInboxItemThreads)
      .where(inArray(juniorInboxItemThreads.itemId, [...ids])),
  ]);
}
