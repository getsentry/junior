import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { CoreHooksContext } from "@/chat/plugin-hooks/core-registration";
import { logException, logInfo } from "@/chat/logging";
import type { CoreRegistration } from "@/chat/plugin-hooks/core-registration";
import { closeInboxItemsAnsweredByReply } from "./actions";
import type { InboxItemDelivery } from "./changes";
import { inboxRetention } from "./retention";
import {
  collectInboxSnoozeMatchKeys,
  fireInboxSnoozeTriggers,
  hasInboxSnoozeMatch,
  runInboxSnoozeTimers,
} from "./snoozes/triggers";

export function inboxRegistration(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins"> &
    CoreHooksContext,
  delivery: InboxItemDelivery,
): CoreRegistration {
  return {
    manifest: {
      name: "inbox",
      displayName: "Inbox",
      description: "Work that waits for a person",
    },
    coreHooks: {
      events: {
        hasMatch: (events) => hasInboxSnoozeMatch(app.sql.db(), events),
        matchKeys: ({ eventTypes, identifiers, namespace }) =>
          collectInboxSnoozeMatchKeys(app.sql.db(), {
            eventTypes,
            identifiers,
            namespace,
          }),
        async receive(event) {
          await fireInboxSnoozeTriggers(app, event);
          return { startedWork: false };
        },
      },
      async heartbeat(nowMs) {
        try {
          const woke = await runInboxSnoozeTimers(app, nowMs);
          if (woke > 0) {
            logInfo("inbox_snoozes.heartbeat.woken", {
              "app.inbox_snooze.count": woke,
            });
          }
        } catch (error) {
          logException(error, "inbox_snoozes.heartbeat.failed");
        }
      },
      retention: inboxRetention,
      async personReplied({ person, text, threadId }) {
        await closeInboxItemsAnsweredByReply(app, {
          delivery,
          resolveUser: async () => person,
          text,
          threadId,
        });
      },
    },
  };
}
