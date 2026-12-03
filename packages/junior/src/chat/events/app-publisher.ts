import type { AppContext } from "@/app/context-types";
import type { Event, EventData } from "@sentry/junior-plugin-api";
import type { StateAdapter } from "chat";
import { ingestEventAutomations } from "@/chat/event-automations/ingest";
import {
  collectEventAutomationMatchKeys,
  findMatchingEventAutomations,
} from "@/chat/event-automations/store";
import { ingestEvent } from "@/chat/events/ingest";
import {
  collectEventMatchKeys,
  findMatchingWatches,
} from "@/chat/events/store";
import { buildEventCatalog } from "@/chat/events/runtime-catalog";
import {
  collectInboxSnoozeMatchKeys,
  fireInboxSnoozeTriggers,
  hasInboxSnoozeMatch,
} from "@/chat/inbox-snoozes/triggers";
import { resolveBotSlackTeamId } from "@/chat/events/workspace";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import { createVercelConversationWorkQueue } from "@/chat/task-execution/vercel-queue";
import { mapBounded } from "@/chat/fan-out";

// Each Watch check reads the state adapter. Bound the reads for a webhook
// with many events.
const WATCH_MATCH_CONCURRENCY = 4;

export type EventAppPublisher = {
  hasMatch(events: Event[]): Promise<boolean>;
  neededMatchKeys(input: {
    data?: EventData;
    eventTypes: string[];
    identifiers: string[];
    namespace: string;
  }): Promise<string[]>;
  publish(event: Event): Promise<void>;
};

/** Build the core event publisher used by plugin routes. */
export function createEventAppPublisher(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "paths"
    | "plugins"
    | "queue"
    | "skillDiscovery"
    | "slackBotTeamIds"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  args: {
    conversationWork: () => {
      queue?: ConversationWorkQueue;
      state?: StateAdapter | undefined;
    };
  },
): EventAppPublisher {
  return {
    async hasMatch(events) {
      const work = args.conversationWork();
      // Event automations still key by destination team until that store is
      // conversation-owned.
      const eventAutomationTeamId = await resolveBotSlackTeamId(app);
      const [subscriptions, tasks, snoozed] = await Promise.all([
        mapBounded(
          events,
          (event) =>
            findMatchingWatches(app, {
              data: event.data,
              eventType: event.eventType,
              namespace: event.namespace,
              identifier: event.identifier,
              state: work.state,
            }),
          WATCH_MATCH_CONCURRENCY,
        ),
        eventAutomationTeamId
          ? findMatchingEventAutomations(
              app.sql.db(),
              events,
              eventAutomationTeamId,
              buildEventCatalog(app),
            )
          : Promise.resolve([]),
        hasInboxSnoozeMatch(app.sql.db(), events),
      ]);
      return (
        snoozed ||
        [...subscriptions, ...tasks].some((matched) => matched.length > 0)
      );
    },
    async neededMatchKeys(input) {
      const work = args.conversationWork();
      const eventAutomationTeamId = await resolveBotSlackTeamId(app);
      const [watchKeys, taskKeys, snoozeKeys] = await Promise.all([
        collectEventMatchKeys(app, {
          eventTypes: input.eventTypes,
          identifiers: input.identifiers,
          namespace: input.namespace,
          state: work.state,
        }),
        eventAutomationTeamId
          ? collectEventAutomationMatchKeys(app.sql.db(), {
              catalog: buildEventCatalog(app),
              ...(input.data ? { data: input.data } : undefined),
              eventTypes: input.eventTypes,
              identifiers: input.identifiers,
              namespace: input.namespace,
              teamId: eventAutomationTeamId,
            })
          : Promise.resolve([] as string[]),
        collectInboxSnoozeMatchKeys(app.sql.db(), {
          eventTypes: input.eventTypes,
          identifiers: input.identifiers,
          namespace: input.namespace,
        }),
      ]);
      return [...new Set([...watchKeys, ...taskKeys, ...snoozeKeys])].sort();
    },
    async publish(event) {
      const work = args.conversationWork();
      const queue = work.queue ?? createVercelConversationWorkQueue(app);
      const eventAutomationTeamId = await resolveBotSlackTeamId(app);
      await Promise.all([
        ingestEvent(app, event, {
          queue,
          // Junior runs one Slack bot, so every Watch is in this workspace.
          slackTeamId: eventAutomationTeamId,
          state: work.state,
        }),
        eventAutomationTeamId
          ? ingestEventAutomations(app, event, {
              queue,
              teamId: eventAutomationTeamId,
            })
          : Promise.resolve(),
        // Snoozes belong to Users, not to a Slack workspace.
        fireInboxSnoozeTriggers(app, event),
      ]);
    },
  };
}
