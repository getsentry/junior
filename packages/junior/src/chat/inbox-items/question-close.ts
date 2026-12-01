import { inArray } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorQuestions } from "@/db/schema";
import type { UserInputAnswer } from "./user-input-request";
import { INBOX_SUBJECT_KINDS } from "./subjects";

/**
 * Close the questions of Inbox items that just closed, in the caller's
 * transaction when it has one. A question holds its own `closed_at`, so a
 * read of the Conversation's questions sees that it no longer waits. An
 * answer also records who gave it, the person who closed the item, and when.
 */
export async function closeItemQuestions(
  tx: JuniorDatabase,
  items: readonly { subjectId: string; subjectKind: string }[],
  now: Date,
  close: { answer?: UserInputAnswer; closedByUserId?: string } = {},
): Promise<void> {
  const ids = items.flatMap((item) =>
    item.subjectKind === INBOX_SUBJECT_KINDS.question ? [item.subjectId] : [],
  );
  if (ids.length === 0) return;
  await tx
    .update(juniorQuestions)
    .set({
      ...(close.answer
        ? {
            answer: close.answer,
            answeredAt: now,
            answeredByUserId: close.closedByUserId ?? null,
          }
        : undefined),
      closedAt: now,
      updatedAt: now,
    })
    .where(inArray(juniorQuestions.id, ids));
}
