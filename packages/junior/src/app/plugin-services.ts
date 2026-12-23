import type { AppContext } from "@/app/context-types";
import { createPluginCodeChanges } from "@/chat/code/plugin-code-changes";
import { createInboxItemShow } from "@/chat/slack/inbox-item-show";
import { createPluginThreads } from "@/chat/related-threads/plugin-threads";
import type { PluginServices } from "@/chat/plugins/context";
import { createPluginInboxItems } from "@/inbox/plugin";
import { createPluginThreadChanges } from "@/inbox/plugin-thread-changes";

export function createPluginServices(
  app: Pick<
    AppContext,
    | "apns"
    | "config"
    | "coreRegistrations"
    | "plugins"
    | "queue"
    | "slackAdapter"
    | "slackWorkspace"
    | "sql"
    | "state"
    | "stores"
    | "threadLinkTypes"
  >,
): PluginServices {
  const show = createInboxItemShow(app, () => app.slackAdapter());
  return {
    codeChanges: (plugin) => createPluginCodeChanges(app, plugin),
    inboxItems: (plugin, threadId) =>
      createPluginInboxItems(app, { plugin, show, threadId }),
    threads: (plugin, threadId, search) =>
      createPluginThreads(app, threadId, plugin, search),
    threadChanges: (plugin) => createPluginThreadChanges(app, { plugin, show }),
  };
}
