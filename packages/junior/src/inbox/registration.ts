import type { AppContext } from "@/app/context-types";
import { logException, logInfo } from "@/chat/logging";
import type { CoreRegistration } from "@/chat/plugins/core-registration";
import {
  collectInboxSnoozeMatchKeys,
  fireInboxSnoozeTriggers,
  hasInboxSnoozeMatch,
  runInboxSnoozeTimers,
} from "./snoozes/triggers";

export function inboxRegistration(
  app: Pick<AppContext, "apns" | "config" | "plugins" | "sql" | "state">,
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
    },
  };
}
