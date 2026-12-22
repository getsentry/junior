import type { AppContext } from "@/app/context-types";
import type {
  Event,
  EventData,
  PublishResult,
} from "@sentry/junior-plugin-api";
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
  publish(event: Event): Promise<PublishResult>;
};

export function createEventAppPublisher(
  app: Pick<
    AppContext,
    | "apns"
    | "catalog"
    | "config"
    | "engine"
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
  const hasMatch = async (events: Event[]): Promise<boolean> => {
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
  };
  return {
    hasMatch,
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
    async publish(event) {
      if (event.author && !event.terminal && !(await hasMatch([event]))) {
        return { startedWork: false };
      }
      const author = await resolveAdmittedAuthor(app, event);
      if (!author) return { startedWork: false };
      const teamId = await resolveBotSlackTeamId(app);
      const [watches, automations] = await Promise.all([
        ingestEvent(app, event, { author, slackTeamId: teamId }),
        teamId
          ? ingestEventAutomations(app, event, { author, teamId })
          : undefined,
        fireInboxSnoozeTriggers(app, event),
      ]);
      return {
        startedWork: watches.enqueued > 0 || (automations?.dispatched ?? 0) > 0,
      };
    },
  };
}
