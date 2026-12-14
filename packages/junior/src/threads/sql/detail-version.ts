import { inArray, sql } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreads } from "@/db/schema";

export const nextDetailVersion = sql`${juniorThreads.detailVersion} + 1`;

function bumpDetailVersion(
  db: JuniorDatabase,
  conversationIds: readonly string[],
) {
  return db
    .update(juniorThreads)
    .set({ detailVersion: nextDetailVersion })
    .where(inArray(juniorThreads.conversationId, [...conversationIds]));
}

export function threadDetailTouch(
  db: JuniorDatabase,
  conversationIds: readonly string[],
) {
  return db.$with("conversation_detail_touch").as(
    bumpDetailVersion(db, conversationIds).returning({
      conversationId: juniorThreads.conversationId,
    }),
  );
}

export async function touchThreadDetail(
  db: JuniorDatabase,
  conversationIds: readonly string[],
): Promise<void> {
  if (conversationIds.length === 0) return;
  await bumpDetailVersion(db, conversationIds);
}
