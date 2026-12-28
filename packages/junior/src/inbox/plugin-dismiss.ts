import type { BaseContext } from "@/base-context";
import { and, eq, ne } from "drizzle-orm";
import { touchThreadDetail } from "@/db/thread-detail-version";
import { juniorInboxItemAssignees, juniorInboxItems } from "@/db/schema";
import { leaveInboxItem } from "@/inbox-items/deliveries";
import { ownerThreadId, type InboxItem } from "@/inbox-items/store";

export async function leavePluginInboxItem(
  app: Pick<BaseContext, "sql">,
  args: {
    item: InboxItem;
    nowMs: number;
    userId: string;
  },
): Promise<"closed" | "last" | "left"> {
  const { item, nowMs, userId } = args;
  const db = app.sql.db();
  const outcome = await db.transaction(async (tx) => {
    const updated = await tx
      .update(juniorInboxItems)
      .set({ updatedAt: new Date(nowMs) })
      .where(
        and(
          eq(juniorInboxItems.id, item.id),
          eq(juniorInboxItems.status, "open"),
        ),
      )
      .returning({ id: juniorInboxItems.id });
    if (!updated[0]) return "closed";
    const [other] = await tx
      .select({ userId: juniorInboxItemAssignees.userId })
      .from(juniorInboxItemAssignees)
      .where(
        and(
          eq(juniorInboxItemAssignees.itemId, item.id),
          ne(juniorInboxItemAssignees.userId, userId),
        ),
      )
      .limit(1);
    if (!other) return "last";
    await tx
      .delete(juniorInboxItemAssignees)
      .where(
        and(
          eq(juniorInboxItemAssignees.itemId, item.id),
          eq(juniorInboxItemAssignees.userId, userId),
        ),
      );
    const owner = ownerThreadId(item);
    await touchThreadDetail(tx, owner ? [owner] : []);
    return "left";
  });
  if (outcome === "left") {
    await leaveInboxItem(db, { itemId: item.id, nowMs, userIds: [userId] });
  }
  return outcome;
}
