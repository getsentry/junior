import { inArray } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorQuestions } from "@/db/schema";
import { INBOX_SUBJECT_KINDS } from "@/inbox-items/subjects";

export async function closeItemQuestions(
  tx: JuniorDatabase,
  items: readonly { subjectId: string; subjectKind: string }[],
  now: Date,
): Promise<void> {
  const ids = items.flatMap((item) =>
    item.subjectKind === INBOX_SUBJECT_KINDS.question ? [item.subjectId] : [],
  );
  if (ids.length === 0) return;
  await tx
    .update(juniorQuestions)
    .set({ closedAt: now, updatedAt: now })
    .where(inArray(juniorQuestions.id, ids));
}
