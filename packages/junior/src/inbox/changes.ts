import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { ShowInboxItem } from "@/inbox-items/deliveries";
import { withSpan } from "@/chat/logging";
import { sendInboxItemMessages, type InboxItemChange } from "./messages";
import type { InboxItem } from "@/inbox-items/store";

export interface InboxItemDelivery {
  show: ShowInboxItem;
}

export async function deliverInboxItemChange(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins">,
  args: {
    change?: InboxItemChange;
    delivery: InboxItemDelivery;
    exceptThreadId?: string | undefined;
    item: InboxItem;
    nowMs: number;
  },
): Promise<void> {
  const { change, delivery, item } = args;
  await withSpan(
    "inbox_item.deliver",
    "inbox_item.deliver",
    {},
    async () => {
      const results = await Promise.allSettled([
        delivery.show(item.id, item),
        change
          ? sendInboxItemMessages(app, {
              change,
              exceptThreadId: args.exceptThreadId,
              item,
              nowMs: args.nowMs,
            })
          : undefined,
      ]);
      const failed = results.find((result) => result.status === "rejected");
      if (failed) throw failed.reason;
    },
    {
      "app.inbox_item.id": item.id,
      "app.inbox_item.change": change?.kind ?? "content",
      "app.inbox_item.kind": item.kind,
      "app.inbox_item.status": item.status,
      "app.inbox_item.visibility": item.visibility,
      "app.inbox_item.conversation_count": item.threadIds.length,
    },
  );
}
