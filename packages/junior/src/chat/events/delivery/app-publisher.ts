import type { AppContext } from "@/app/context-types";
import type { Event, PublishResult } from "@sentry/junior-plugin-api";
import { resolveAdmittedAuthor } from "@/chat/events/admitted-author";
import { ingestEvent } from "@/chat/events/delivery/ingest";
import {
  collectEventMatchKeys,
  findMatchingWatches,
} from "@/chat/events/store";
import { resolveBotSlackTeamId } from "@/chat/identities/slack-workspace";
import type {
  EventConsumer,
  EventMatchKeysInput,
} from "@/chat/plugin-hooks/core-registration";
import { mapBounded } from "@/fan-out";

const WATCH_MATCH_CONCURRENCY = 4;

export type EventAppPublisher = {
  hasMatch(events: Event[]): Promise<boolean>;
  neededMatchKeys(input: EventMatchKeysInput): Promise<string[]>;
  publish(event: Event): Promise<PublishResult>;
};

type PublisherApp = Pick<
  AppContext,
  | "config"
  | "coreRegistrations"
  | "plugins"
  | "queue"
  | "slackBotTeamIds"
  | "sql"
  | "state"
  | "stores"
>;

function watchConsumer(app: PublisherApp): EventConsumer {
  return {
    async hasMatch(events) {
      const watches = await mapBounded(
        events,
        (event) =>
          findMatchingWatches(app, {
            data: event.data,
            eventType: event.eventType,
            namespace: event.namespace,
            identifier: event.identifier,
          }),
        WATCH_MATCH_CONCURRENCY,
      );
      return watches.some((matched) => matched.length > 0);
    },
    matchKeys: ({ eventTypes, identifiers, namespace }) =>
      collectEventMatchKeys(app, { eventTypes, identifiers, namespace }),
    async receive(event, author) {
      const { enqueued } = await ingestEvent(app, event, {
        author,
        slackTeamId: await resolveBotSlackTeamId(app),
      });
      return { startedWork: enqueued > 0 };
    },
  };
}

export function createEventAppPublisher(app: PublisherApp): EventAppPublisher {
  const consumers = [
    watchConsumer(app),
    ...app.coreRegistrations.flatMap(
      (registration) => registration.coreHooks?.events ?? [],
    ),
  ];
  const hasMatch = async (events: Event[]): Promise<boolean> => {
    const matched = await mapBounded(consumers, (consumer) =>
      consumer.hasMatch(events),
    );
    return matched.includes(true);
  };
  return {
    hasMatch,
    async neededMatchKeys(input) {
      const keys = await mapBounded(consumers, (consumer) =>
        consumer.matchKeys(input),
      );
      return [...new Set(keys.flat())].sort();
    },
    async publish(event) {
      if (event.author && !event.terminal && !(await hasMatch([event]))) {
        return { startedWork: false };
      }
      const author = await resolveAdmittedAuthor(app, event);
      if (!author) return { startedWork: false };
      const results = await mapBounded(consumers, (consumer) =>
        consumer.receive(event, author),
      );
      return { startedWork: results.some((result) => result.startedWork) };
    },
  };
}
