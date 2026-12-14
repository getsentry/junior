import type { AppContext } from "@/app/context-types";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { nextDetailVersion } from "@/threads/sql/detail-version";
import type { Thread } from "@/threads/store";
import { juniorThreads } from "@/db/schema";
import { isTopLevel } from "@/threads/kind-behavior";
import { topLevelThread } from "@/threads/sql/listed";
import { threadAncestorsOrSelf } from "@/threads/sql/subtree";

export function canPauseThreadDelivery(
  conversation: Pick<Thread, "location" | "parentConversationId">,
): boolean {
  return isTopLevel(conversation) && conversation.location !== undefined;
}

const rootThread = (conversationId: string) =>
  and(eq(juniorThreads.conversationId, conversationId), topLevelThread());

export async function pauseThreadDelivery(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): Promise<boolean> {
  const rows = await app.sql
    .db()
    .update(juniorThreads)
    .set({ deliveryPausedAt: new Date(), detailVersion: nextDetailVersion })
    .where(
      and(rootThread(conversationId), isNull(juniorThreads.deliveryPausedAt)),
    )
    .returning({ conversationId: juniorThreads.conversationId });
  return rows.length > 0;
}

export async function resumeThreadDelivery(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): Promise<boolean> {
  const rows = await app.sql
    .db()
    .update(juniorThreads)
    .set({ deliveryPausedAt: null, detailVersion: nextDetailVersion })
    .where(
      and(
        rootThread(conversationId),
        isNotNull(juniorThreads.deliveryPausedAt),
      ),
    )
    .returning({ conversationId: juniorThreads.conversationId });
  return rows.length > 0;
}

export async function isThreadDeliveryPaused(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): Promise<boolean> {
  const [row] = await app.sql
    .db()
    .select({ id: juniorThreads.conversationId })
    .from(juniorThreads)
    .where(
      and(
        sql`${juniorThreads.conversationId} IN ${threadAncestorsOrSelf(sql`${conversationId}`)}`,
        isNotNull(juniorThreads.deliveryPausedAt),
      ),
    )
    .limit(1);
  return Boolean(row);
}
