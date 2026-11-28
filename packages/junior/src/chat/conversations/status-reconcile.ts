/**
 * Each heartbeat corrects stored Conversation statuses that no write
 * changes (`self-heals`): a Watch that expires, a sign-in wait that ends a
 * day after its request, and a queued or running Turn whose end missed its
 * write. It also fills the status of rows that have none, such as rows from
 * before the column. Each step reads one bounded page.
 */
import { and, gt, inArray, isNull, lte } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import {
  listConversationsWithWatches,
  syncWatchExpiry,
} from "@/chat/events/store";
import { mapBounded } from "@/chat/fan-out";
import { logInfo, logWarn } from "@/chat/logging";
import { juniorConversations } from "@/db/schema";
import {
  readStatusDrift,
  refreshConversationStatus,
} from "./sql/stored-status";

const EXPIRED_WATCH_PAGE = 200;
const UNSET_STATUS_PAGE = 1_000;
const DRIFT_PAGE = 500;
// A sign-in wait ends a day after its request, and the request is activity.
const NEEDS_INPUT_WINDOW_MS = 2 * 24 * 60 * 60 * 1_000;

/** Correct one page of stored Conversation statuses of each kind. */
export async function reconcileConversationStatuses(
  db: JuniorDatabase,
  nowMs: number,
): Promise<void> {
  const conversations = juniorConversations;
  const id = { conversationId: conversations.conversationId };

  // The stored expiry is the latest of the Watches that it saw. Read them
  // again, so a Watch that a concurrent write missed keeps the row `idle`.
  const expired = await db
    .select(id)
    .from(conversations)
    .where(lte(conversations.watchExpiresAt, new Date(nowMs)))
    .limit(EXPIRED_WATCH_PAGE);
  await mapBounded(expired, (row) =>
    syncWatchExpiry(row.conversationId, { nowMs }),
  );

  const unset = (
    await db
      .select(id)
      .from(conversations)
      .where(isNull(conversations.status))
      .limit(UNSET_STATUS_PAGE)
  ).map((row) => row.conversationId);
  if (unset.length > 0) {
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

  const drift = await readStatusDrift(
    db,
    and(
      inArray(conversations.status, ["working", "needs_input"]),
      gt(conversations.lastActivityAt, new Date(nowMs - NEEDS_INPUT_WINDOW_MS)),
    )!,
    DRIFT_PAGE,
  );
  for (const row of drift) {
    // A sign-in wait that ends is expected. A Turn that ended without a
    // status write is a write point that the status missed.
    const log = row.stored === "working" ? logWarn : logInfo;
    log("conversation_status.reconciled", {
      "gen_ai.conversation.id": row.conversationId,
      "app.conversation_status.stored": row.stored,
      "app.conversation_status.next": row.next,
    });
  }
  await refreshConversationStatus(
    db,
    drift.map((row) => row.conversationId),
  );
}
