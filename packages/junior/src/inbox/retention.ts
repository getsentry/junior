import { and, eq, inArray, ne, not, notExists, or } from "drizzle-orm";
import { logInfo } from "@/chat/logging";
import type { RetentionHooks } from "@/chat/plugin-hooks/core-registration";
import { juniorInboxItems, juniorQuestions } from "@/db/schema";
import { touchThreadDetail } from "@/db/thread-detail-version";
import { inboxItemAddedByAnyAutomation } from "@/inbox-items/access";
import {
  inboxItemIsPrivate,
  inboxItemOwnedByThreads,
  inboxItemOwnerThreadId,
  joinInboxItemOwner,
} from "@/inbox-items/owner";
import { itemQuestion } from "@/inbox-items/question-content";
import { deleteExpiredInboxSnoozes } from "@/inbox-items/snoozes";
import { dismissOpenInboxItems } from "@/inbox-items/store";

function isDeletedWithThread() {
  return or(
    ne(juniorInboxItems.status, "open"),
    not(inboxItemAddedByAnyAutomation()),
  );
}

export const inboxRetention: RetentionHooks = {
  async deleteExpired(db, nowMs) {
    const deleted = await deleteExpiredInboxSnoozes(db, nowMs);
    if (deleted > 0) {
      logInfo("inbox_snoozes.retention.deleted", {
        "app.inbox_snooze.count": deleted,
      });
    }
  },
  async purgeThreads(db, { nowMs, scrubMetadata, threadIds }) {
    await dismissOpenInboxItems(db, {
      ownerThreadIds: threadIds,
      nowMs,
      reason: "Thread purged",
    });
    if (!scrubMetadata) return;
    await db
      .delete(juniorInboxItems)
      .where(
        and(
          inboxItemOwnedByThreads(threadIds),
          inArray(
            juniorInboxItems.id,
            joinInboxItemOwner(
              db
                .select({ id: juniorInboxItems.id })
                .from(juniorInboxItems)
                .$dynamic(),
            ).where(
              and(inboxItemOwnedByThreads(threadIds), inboxItemIsPrivate()),
            ),
          ),
          isDeletedWithThread(),
        ),
      );
    await db
      .delete(juniorQuestions)
      .where(
        and(
          inArray(juniorQuestions.threadId, threadIds),
          notExists(
            db
              .select({ id: juniorInboxItems.id })
              .from(juniorInboxItems)
              .where(itemQuestion),
          ),
        ),
      );
    await touchThreadDetail(db, threadIds);
  },
  threadIdsToPurge(db, content) {
    if (content === "any") {
      return db
        .select({ id: inboxItemOwnerThreadId() })
        .from(juniorInboxItems)
        .where(
          and(
            eq(juniorInboxItems.status, "open"),
            not(inboxItemAddedByAnyAutomation()),
          ),
        );
    }
    return joinInboxItemOwner(
      db
        .select({ id: inboxItemOwnerThreadId() })
        .from(juniorInboxItems)
        .$dynamic(),
    ).where(and(inboxItemIsPrivate(), isDeletedWithThread()));
  },
};
