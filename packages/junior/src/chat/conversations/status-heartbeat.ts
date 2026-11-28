/**
 * Each heartbeat writes the stored Conversation statuses that change with
 * time and no write: a row whose `status_expires_at` passed, because its
 * last Watch or its sign-in wait ended. It also backfills, once, the rows
 * from before the column. Each step reads one bounded page.
 */
import { isNull, lte } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import {
  listConversationsWithWatches,
  syncWatchExpiry,
} from "@/chat/events/store";
import { mapBounded } from "@/chat/fan-out";
import { logInfo } from "@/chat/logging";
import { juniorConversations } from "@/db/schema";
import { refreshConversationStatus } from "./sql/stored-status";

const EXPIRED_PAGE = 200;
const UNSET_STATUS_PAGE = 1_000;

/** Write the statuses whose time passed, and backfill one page of rows. */
export async function runConversationStatusHeartbeat(
  db: JuniorDatabase,
  nowMs: number,
): Promise<void> {
  const conversations = juniorConversations;
  const id = { conversationId: conversations.conversationId };

  // A sync reads the row's Watches from Redis again, then sets its status.
  const expired = await db
    .select(id)
    .from(conversations)
    .where(lte(conversations.statusExpiresAt, new Date(nowMs)))
    .limit(EXPIRED_PAGE);
  await mapBounded(expired, (row) =>
    syncWatchExpiry(row.conversationId, { nowMs }),
  );

  // The backfill copies a row's Watches before it fills the status, so a
  // Watch from before the column keeps the row `idle`.
  const unset = (
    await db
      .select(id)
      .from(conversations)
      .where(isNull(conversations.status))
      .limit(UNSET_STATUS_PAGE)
  ).map((row) => row.conversationId);
  if (unset.length === 0) return;
  const watched = await listConversationsWithWatches({
    conversationIds: unset,
  });
  await mapBounded(watched, (conversationId) =>
    syncWatchExpiry(conversationId, { nowMs }),
  );
  await refreshConversationStatus(db, unset, { fill: true });
  logInfo("conversation_status.filled", {
    "app.conversation_status.count": unset.length,
  });
}
