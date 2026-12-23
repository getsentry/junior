import type { AppContext } from "@/app/context-types";
import { createPluginCodeChanges } from "@/chat/code/plugin-code-changes";
import { createInboxItemShow } from "@/chat/notifications/inbox-item-show";
import type { PluginServices } from "@/chat/plugins/core-registration";
import { createPluginInboxItems } from "@/inbox/plugin";
import { createPluginThreadChanges } from "@/inbox/plugin-thread-changes";

export function createPluginServices(
  app: Pick<
    AppContext,
    | "apns"
    | "config"
    | "plugins"
    | "queue"
    | "slackAdapter"
    | "sql"
    | "state"
    | "stores"
  >,
): PluginServices {
  const show = createInboxItemShow(app, () => app.slackAdapter());
  return {
    codeChanges: (plugin) => createPluginCodeChanges(app, plugin),
    inboxItems: (plugin, threadId) =>
      createPluginInboxItems(app, { plugin, show, threadId }),
    threadChanges: (plugin) => createPluginThreadChanges(app, { plugin, show }),
  };
}
