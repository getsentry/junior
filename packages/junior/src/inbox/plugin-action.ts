import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { SlackWorkspaceContext } from "@/chat/slack-workspace";
import type { CoreHooksContext } from "@/chat/plugin-hooks/core-registration";
import { createEventAppPublisher } from "@/chat/events/delivery/app-publisher";
import { createPluginEventPublisher } from "@/chat/plugin-hooks/routes";
import { basePluginContext } from "@/chat/plugins/base-plugin-context";
import { createPluginState } from "@/chat/plugin-hooks/state";
import { createPluginThreadWatches } from "@/chat/plugin-hooks/watches";
import { inboxItemPlugin } from "@/inbox-items/access";
import type { InboxItemDelivery } from "./changes";
import { createPluginInboxItems } from "./plugin";
import { ownerThreadId, type InboxItem } from "@/inbox-items/store";

export async function runPluginInboxItemAction(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins" | "pluginServices"> &
    SlackWorkspaceContext &
    CoreHooksContext,
  args: {
    action: string;
    delivery: InboxItemDelivery;
    item: InboxItem;
    nowMs: number;
  },
): Promise<void> {
  const { item } = args;
  const pluginName = inboxItemPlugin(item);
  const threadId = ownerThreadId(item);
  if (!pluginName || !threadId) return;
  const plugin = app.plugins.find((p) => p.manifest.name === pluginName);
  const hook = plugin?.hooks?.inboxItemAction;
  if (!plugin || !hook) return;
  const events = createEventAppPublisher(app);
  await hook({
    ...basePluginContext(app, plugin),
    action: args.action,
    codeChanges: app.pluginServices.codeChanges(pluginName),
    threadId,
    subject: {
      id: item.subject.id,
      kind: item.subject.kind.slice(pluginName.length + 1),
    },
    events: createPluginEventPublisher(plugin, events),
    itemId: item.id,
    nowMs: args.nowMs,
    inboxItems: {
      forThread: (threadId) =>
        createPluginInboxItems(app, {
          threadId,
          plugin: pluginName,
          show: args.delivery.show,
        }),
    },
    state: createPluginState(app, pluginName),
    watches: createPluginThreadWatches(app, plugin, threadId),
  });
}
