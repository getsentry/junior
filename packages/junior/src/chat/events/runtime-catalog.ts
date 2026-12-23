import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import {
  CORE_EVENT_NAMESPACE,
  eventCatalogEntry,
  type EventCatalog,
} from "@/chat/events/catalog";
import { agentEvents } from "@/chat/events/agent-events";
import { workspaceSnapshotEvents } from "@/chat/events/workspace-snapshot";
import {
  SLACK_EVENT_NAMESPACE,
  slackChannelMessageEvents,
} from "@/chat/events/slack-channel-messages";

export function buildEventCatalog(
  app: Pick<BaseContext, "config"> & Pick<PluginsContext, "plugins">,
): EventCatalog {
  const snapshot = workspaceSnapshotEvents();
  const agent = agentEvents();
  const catalog: Record<string, EventCatalog[string]> = {
    [CORE_EVENT_NAMESPACE]: eventCatalogEntry({
      displayName: app.config.bot.name,
      resourceTypes: [
        ...snapshot.resourceTypes,
        ...agent.resourceTypes,
        {
          type: "timer",
          supportedEvents: ["timer.fired"],
          suggestedEvents: [],
        },
      ],
      events: {
        ...snapshot.events,
        ...agent.events,
        "timer.fired": { reach: "resource" },
      },
      limits: {
        ...snapshot.limits,
        ...agent.limits,
        timer: {
          automation: false,
          watch: false,
          watchUnavailableMessage: "Use watchTimer to create a timer Watch.",
        },
      },
    }),
    [SLACK_EVENT_NAMESPACE]: eventCatalogEntry({
      ...slackChannelMessageEvents(),
      displayName: "Slack",
    }),
  };
  for (const plugin of app.plugins) {
    const registration = plugin.events;
    if (!registration || registration.isEnabled?.() === false) {
      continue;
    }
    if (
      plugin.manifest.name === CORE_EVENT_NAMESPACE ||
      plugin.manifest.name === SLACK_EVENT_NAMESPACE
    ) {
      throw new Error(
        `Plugin "${plugin.manifest.name}" cannot register events; that namespace is reserved for core events`,
      );
    }
    catalog[plugin.manifest.name] = eventCatalogEntry({
      ...registration,
      displayName: plugin.manifest.displayName,
    });
  }
  return catalog;
}
