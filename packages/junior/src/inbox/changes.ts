import type { AppContext } from "@/app/context-types";
import { withSpan } from "@/chat/logging";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import { sendInboxItemMessages, type InboxItemChange } from "./messages";
import type { InboxItem } from "./store";

export type ShowInboxItem = (itemId: string, item?: InboxItem) => Promise<void>;

export interface InboxItemDelivery {
  queue: ThreadWorkQueue;
  show: ShowInboxItem;
}

export async function deliverInboxItemChange(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: {
    change?: InboxItemChange;
    delivery: InboxItemDelivery;
    exceptConversationId?: string | undefined;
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
              exceptConversationId: args.exceptConversationId,
              item,
              nowMs: args.nowMs,
              queue: delivery.queue,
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
      "app.inbox_item.conversation_count": item.conversationIds.length,
    },
  );
}
