import type { AppContext } from "@/app/context-types";
import type { Event, EventData } from "@sentry/junior-plugin-api";
import { ingestEventAutomations } from "@/automations/events/ingest";
import {
  collectEventAutomationMatchKeys,
  findMatchingEventAutomations,
} from "@/automations/events/store";
import { resolveAdmittedAuthor } from "@/chat/events/admitted-author";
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
} from "@/inbox/snoozes/triggers";
import { resolveBotSlackTeamId } from "@/chat/events/workspace";
import { mapBounded } from "@/fan-out";

const WATCH_MATCH_CONCURRENCY = 4;

export type EventAppPublisher = {
  hasMatch(events: Event[]): Promise<boolean>;
  neededMatchKeys(input: {
    data?: EventData;
    eventTypes: string[];
    identifiers: string[];
    namespace: string;
  }): Promise<string[]>;
  acceptsAuthor(event: Event): Promise<boolean>;
  publish(event: Event): Promise<void>;
};

async function fireSnoozes(
  app: Parameters<typeof fireInboxSnoozeTriggers>[0] &
    Parameters<typeof resolveAdmittedAuthor>[0],
  event: Event,
): Promise<void> {
  if (
    (await hasInboxSnoozeMatch(app.sql.db(), [event])) &&
    (await resolveAdmittedAuthor(app, event))
  ) {
    await fireInboxSnoozeTriggers(app, event);
  }
}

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
): EventAppPublisher {
  return {
    async hasMatch(events) {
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
      const eventAutomationTeamId = await resolveBotSlackTeamId(app);
      const [watchKeys, taskKeys, snoozeKeys] = await Promise.all([
        collectEventMatchKeys(app, {
          eventTypes: input.eventTypes,
          identifiers: input.identifiers,
          namespace: input.namespace,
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
    async acceptsAuthor(event) {
      try {
        return Boolean(await resolveAdmittedAuthor(app, event));
      } catch {
        return false;
      }
    },
    async publish(event) {
      const eventAutomationTeamId = await resolveBotSlackTeamId(app);
      await Promise.all([
        ingestEvent(app, event, {
          slackTeamId: eventAutomationTeamId,
        }),
        eventAutomationTeamId
          ? ingestEventAutomations(app, event, {
              teamId: eventAutomationTeamId,
            })
          : Promise.resolve(),
        fireSnoozes(app, event),
      ]);
    },
  };
}
