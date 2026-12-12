import type { AppContext } from "@/app/context-types";
import {
  eventTriggerProblems,
  normalizeEventIdentifier,
  type PluginThreadWatches,
  type PluginEventToolContext,
  type PluginRegistration,
} from "@sentry/junior-plugin-api";
import { eventCatalogEntry } from "@/chat/events/catalog";
import { createWatch, listWatches, turnEvents } from "@/chat/events/store";
import type { WatchCreator } from "@/chat/events/watch-creator";
import { deliveredQuietEvents, isChildAgent } from "@/chat/events/quiet-events";
import { RESOURCE_SUBSCRIPTION_DEFAULT_TTL_MS } from "@/chat/events/tool-support";

/**
 * Let a plugin create Watches for one Conversation on its own resources,
 * from a tool or from the answer to one of its Inbox items.
 */
export function createPluginWatches(
  app: Pick<AppContext, "config" | "sql" | "state">,
  plugin: PluginRegistration,
  conversationId: string,
  creator?: WatchCreator,
): PluginEventToolContext {
  const pluginName = plugin.manifest.name;
  const canSubscribe =
    Boolean(plugin.events) && plugin.events?.isEnabled?.() !== false;
  return {
    canSubscribe,
    async subscribe(input) {
      if (!canSubscribe) {
        throw new Error("Watches are not available in this conversation.");
      }
      const registration = plugin.events;
      const resourceType = registration?.resourceTypes.find(
        (candidate) => candidate.type === input.resource.type,
      );
      if (
        input.resource.namespace !== pluginName ||
        !registration ||
        !resourceType ||
        input.events.length === 0 ||
        input.events.some(
          (eventType) => !resourceType.supportedEvents.includes(eventType),
        )
      ) {
        throw new Error(
          "Watch contains an event or resource that the plugin does not support.",
        );
      }
      const problems = input.match
        ? eventTriggerProblems(
            eventCatalogEntry(registration),
            {
              events: input.events,
              match: input.match,
              resourceType: input.resource.type,
            },
            { inputKeys: false },
          )
        : [];
      if (problems.length > 0) {
        throw new Error(
          `Watch match does not fit its events: ${problems.map((problem) => problem.message).join(" ")}`,
        );
      }
      const subscription = await createWatch(app, {
        conversationId,
        // Plugin code wrote the intent, so it clears only `unrequested`.
        creator: creator ? { ...creator, plugin: pluginName } : undefined,
        events: input.events,
        expiresAtMs: Date.now() + RESOURCE_SUBSCRIPTION_DEFAULT_TTL_MS,
        guidance: input.guidance,
        intent: input.intent,
        label: input.resource.label,
        ...(input.match ? { match: input.match } : undefined),
        namespace: pluginName,
        identifier: normalizeEventIdentifier(
          registration,
          input.resource.identifier,
        ),
        quietEvents: input.quietEvents,
        resourceType: input.resource.type,
      });
      // Quiet Events never wake the Conversation, so the agent does not
      // count on them. It can still watch them with watchEvents.
      const quiet = deliveredQuietEvents(
        subscription,
        registration.events,
        await isChildAgent(app, conversationId),
      );
      return {
        events: subscription.events.filter(
          (eventType) => !quiet.includes(eventType),
        ),
        id: subscription.id,
      };
    },
  };
}

/**
 * Let a plugin read and create the Watches of one Conversation outside a
 * tool call, such as when a person answers one of its Inbox items.
 */
export function createPluginThreadWatches(
  app: Pick<AppContext, "config" | "sql" | "state">,
  plugin: PluginRegistration,
  conversationId: string,
): PluginThreadWatches {
  return {
    ...createPluginWatches(app, plugin, conversationId),
    async watching({ eventType, identifier }) {
      const normalized = normalizeEventIdentifier(plugin.events, identifier);
      const watches = await listWatches(app, { conversationId });
      return watches.some(
        (watch) =>
          watch.namespace === plugin.manifest.name &&
          watch.identifier === normalized &&
          turnEvents(watch).includes(eventType),
      );
    },
  };
}
