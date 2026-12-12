import type { AppContext } from "@/app/context-types";
import type { StateAdapter } from "chat";
import { eventSchema } from "@sentry/junior-plugin-api";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import { logException, logInfo } from "@/chat/logging";
import { resolveEventAuthor } from "@/chat/identities/trust";
import {
  addQuietEventNote,
  enqueueEventNotification,
} from "@/chat/events/notification";
import { deliveredQuietEvents, isChildAgent } from "@/chat/events/quiet-events";
import { buildEventCatalog } from "@/chat/events/runtime-catalog";
import { resolveEventMentions } from "@/chat/events/people";
import {
  completeResourceWatches,
  deliverWatch,
  findMatchingWatches,
  isQuietEvent,
  type Watch,
} from "@/chat/events/store";
import { slackMention } from "@/chat/slack/mrkdwn";

/** Match a normalized event and enqueue notifications into conversations. */
export async function ingestEvent(
  app: Pick<
    AppContext,
    | "config"
    | "plugins"
    | "queue"
    | "slackBotTeamIds"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  input: unknown,
  options: {
    /**
     * Last check before each delivery. A Watch that it denies, or that it
     * fails for, gets nothing.
     */
    admit?: (subscription: Watch) => Promise<boolean>;
    nowMs?: number;
    queue: ThreadWorkQueue;
    /** Slack workspace whose users Event people resolve to. */
    slackTeamId?: string | undefined;
    state?: StateAdapter | undefined;
  },
): Promise<{ enqueued: number }> {
  const event = eventSchema.parse(input);
  const nowMs = options.nowMs ?? Date.now();
  const subscriptions = await findMatchingWatches(app, {
    data: event.data,
    eventType: event.eventType,
    nowMs,
    namespace: event.namespace,
    identifier: event.identifier,
    state: options.state,
  });
  if (subscriptions.length === 0) {
    await endResourceWatches(app, event, nowMs, options.state);
    return { enqueued: 0 };
  }
  // Only matched Watches pay for the lookups.
  const author = await resolveEventAuthor(app, event);
  if (author.status === "untrusted") {
    logInfo("event.author.untrusted", {
      "app.event.event_type": event.eventType,
      "app.event.namespace": event.namespace,
      "app.event.author.reason": author.reason,
    });
  }
  let people: string[] = [];
  if (options.slackTeamId && event.people?.length) {
    try {
      people = await resolveEventMentions(
        app,
        event.people,
        options.slackTeamId,
      );
    } catch (error) {
      // People only add mentions. Deliver the Event without them.
      logException(error, "event.people.resolve.failed", {
        "app.event.event_type": event.eventType,
        "app.event.namespace": event.namespace,
      });
    }
  }
  // Only the trust decision names the author: it matched the immutable
  // account id. A handle match could point at whoever reused the login.
  const doneBy =
    author.status === "trusted" && author.actor
      ? { mention: slackMention(author.actor.userId), handle: author.handle }
      : undefined;
  // A Conversation whose Turn got this Event from another Watch needs no
  // note that says nobody was told. Watches that start a Turn go first, so
  // the set is complete before any Quiet Event. A duplicate means an earlier
  // delivery already gave the Turn this Event. A Watch that the
  // automated-turn limit pauses, or that fails, adds nothing.
  const turnConversations = new Set<string>();
  const declarations = buildEventCatalog(app)[event.namespace]?.events;
  const children = declarations?.[event.eventType]?.terminal
    ? await childAgents(app, subscriptions, event.eventType)
    : new Set<string>();
  const isQuiet = (subscription: Watch) =>
    deliveredQuietEvents(
      subscription,
      declarations,
      children.has(subscription.conversationId),
    ).includes(event.eventType);
  const ordered = [...subscriptions].sort(
    (left, right) => Number(isQuiet(left)) - Number(isQuiet(right)),
  );
  let enqueued = 0;
  const errors: unknown[] = [];
  const waitDeadlineMs = Date.now() + 10_000;
  /* oxlint-disable no-await-in-loop -- Deliver to Watches in order; dispatch takes an index lock that does not wait. */
  for (const subscription of ordered) {
    // A Quiet Event is delivered, but it is not enqueued: it starts no Turn.
    let quiet = false;
    try {
      const delivered = await deliverWatch(app, {
        data: event.data,
        eventType: event.eventType,
        namespace: event.namespace,
        identifier: event.identifier,
        terminal: event.terminal,
        nowMs,
        state: options.state,
        subscription,
        waitDeadlineMs,
        deliver: async (current) => {
          if (options.admit && !(await options.admit(current))) return false;
          if (isQuiet(current)) {
            quiet = true;
            if (!turnConversations.has(current.conversationId)) {
              await addQuietEventNote(app, { event, subscription: current });
            }
            return true;
          }
          const result = await enqueueEventNotification(app, {
            author,
            doneBy,
            event,
            people,
            queue: options.queue,
            state: options.state,
            subscription: current,
          });
          if (result.status === "held") return false;
          turnConversations.add(current.conversationId);
          return result.status === "appended";
        },
      });
      if (delivered && !quiet) {
        enqueued += 1;
      }
    } catch (error) {
      errors.push(error);
    }
  }
  /* oxlint-enable no-await-in-loop */
  if (errors.length > 0) {
    throw new AggregateError(errors, "Failed to deliver one or more watches");
  }
  // After every delivery, so a retry still finds the Watches that failed.
  await endResourceWatches(app, event, nowMs, options.state);
  return { enqueued };
}

/** Child agents among the Conversations that list this Event as quiet. */
async function childAgents(
  app: Pick<AppContext, "sql">,
  subscriptions: readonly Watch[],
  eventType: string,
): Promise<Set<string>> {
  const conversationIds = [
    ...new Set(
      subscriptions
        .filter((subscription) => isQuietEvent(subscription, eventType))
        .map((subscription) => subscription.conversationId),
    ),
  ];
  const child = await Promise.all(
    // oxlint-disable-next-line junior/bounded-fan-out -- One read for each Conversation with a Quiet Event, usually one.
    conversationIds.map((conversationId) => isChildAgent(app, conversationId)),
  );
  return new Set(conversationIds.filter((_, index) => child[index]));
}

/**
 * A terminal Event ends its resource, so it ends every Watch on it, also
 * the Watches that do not get this Event, such as a draft-only Watch on a
 * merged pull request.
 */
async function endResourceWatches(
  app: Parameters<typeof completeResourceWatches>[0],
  event: { identifier: string; namespace: string; terminal?: boolean },
  nowMs: number,
  state: StateAdapter | undefined,
): Promise<void> {
  if (!event.terminal) return;
  await completeResourceWatches(app, {
    identifier: event.identifier,
    namespace: event.namespace,
    nowMs,
    state,
  });
}
