import type { AppContext } from "@/app/context-types";
import { and, eq, ne } from "drizzle-orm";
import { touchConversationDetail } from "@/chat/conversations/sql/detail-version";
import { juniorInboxItemAssignees, juniorInboxItems } from "@/db/schema";
import { inboxItemPlugin } from "./access";
import { leaveInboxItem } from "./deliveries";
import { ownerConversationId, type InboxItem } from "./store";

/**
 * Return whether the item's assignees hold roles on its object: its plugin
 * registered the subject kind with `assigneeRoles`. A role puts a person on
 * the item outside the owner Conversation, and a dismiss removes only them.
 */
export function hasAssigneeRoles(
  app: Pick<AppContext, "plugins">,
  item: Pick<InboxItem, "subject">,
): boolean {
  const pluginName = inboxItemPlugin(item);
  if (!pluginName) return false;
  const own = item.subject.kind.slice(pluginName.length + 1);
  return Boolean(
    app.plugins
      .find((plugin) => plugin.manifest.name === pluginName)
      ?.inboxSubjects?.find((subject) => subject.kind === own)?.assigneeRoles,
  );
}

/**
 * Take one User off an open item that others stay on. Junior cancels their
 * snooze and clears their push, as when an upsert drops them. Return `last`
 * and change nothing when nobody else is on the item, so the caller closes
 * it, and `closed` when it is closed. The row lock orders two dismisses at
 * once, so the second one sees that it is the last.
 */
export async function leavePluginInboxItem(
  app: Pick<AppContext, "sql">,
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
    const owner = ownerConversationId(item);
    await touchConversationDetail(tx, owner ? [owner] : []);
    return "left";
  });
  if (outcome === "left") {
    await leaveInboxItem(db, { itemId: item.id, nowMs, userIds: [userId] });
  }
  return outcome;
}
