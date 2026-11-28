/**
 * Fills, once, the stored status of the Conversations from before the
 * column. Each heartbeat fills one bounded page, so no migration holds a
 * lock on every row. When none is left, it reads one empty index page.
 */
import { isNull } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import {
  listConversationsWithWatches,
  syncWatching,
} from "@/chat/events/store";
import { mapBounded } from "@/chat/fan-out";
import { logInfo } from "@/chat/logging";
import { juniorConversations } from "@/db/schema";
import { refreshConversationStatus } from "./sql/stored-status";

const PAGE = 1_000;

/** Fill the status of one page of rows that have none. */
export async function backfillConversationStatus(
  db: JuniorDatabase,
): Promise<void> {
  const unset = (
    await db
      .select({ conversationId: juniorConversations.conversationId })
      .from(juniorConversations)
      .where(isNull(juniorConversations.status))
      .limit(PAGE)
  ).map((row) => row.conversationId);
  if (unset.length === 0) return;
  // Copy the Redis Watches first, so a Watch from before the column keeps
  // its row `idle`.
  const watched = await listConversationsWithWatches({
    conversationIds: unset,
  });
  await mapBounded(watched, (conversationId) => syncWatching(conversationId));
  await refreshConversationStatus(db, unset, { fill: true });
  logInfo("conversation_status.filled", {
    "app.conversation_status.count": unset.length,
  });
}
