import { inArray } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorInboxItemAssignees,
  juniorInboxItemConversations,
} from "@/db/schema";

/** The assignee rows and the Conversation link rows of some Inbox items. */
export type ItemLinks = [
  (typeof juniorInboxItemAssignees.$inferSelect)[],
  (typeof juniorInboxItemConversations.$inferSelect)[],
];

/** Read the assignees and the linked Conversations of Inbox items by id. */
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
      .from(juniorInboxItemConversations)
      .where(inArray(juniorInboxItemConversations.itemId, [...ids])),
  ]);
}
