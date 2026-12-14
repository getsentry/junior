import type { AppContext } from "@/app/context-types";
import { agentEventKeys, declaredEventKeys } from "@sentry/junior-plugin-api";
import * as z from "zod";
import {
  CORE_EVENT_NAMESPACE,
  eventNamespaceSchema,
  eventWatchUnavailable,
  requireEventIdentifier,
  registeredEventTypeSchema,
  registeredEventMatchSchema,
  registeredResourceTypeSchema,
  requireValidEventTrigger,
  type EventCatalog,
} from "@/chat/events/catalog";
import { canReadThread } from "@/threads/access";
import { watcherStartedThread } from "@/threads/kind-behavior";
import { AGENT_RESOURCE_TYPE, starterWatchId } from "@/threads/watch-events";
import { AGENT_UPDATE_EVENT_TYPE } from "@/chat/child-agents/result-event-type";
import { createWatch } from "@/chat/events/store";
import {
  RESOURCE_SUBSCRIPTION_DEFAULT_TTL_MS,
  RESOURCE_SUBSCRIPTION_MAX_TTL_MS,
  STOP_WATCHING_TOOL_NAME,
} from "@/chat/events/tool-support";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";

function inputSchema(catalog: EventCatalog) {
  return z
    .object({
      identifier: z
        .string()
        .trim()
        .min(1)
        .describe("Plugin-defined resource identifier."),
      namespace: eventNamespaceSchema(catalog).describe(
        "Enabled plugin namespace for this resource.",
      ),
      resource_type: registeredResourceTypeSchema(catalog).describe(
        "Plugin-defined resource type.",
      ),
      label: z
        .string()
        .trim()
        .min(1)
        .max(500)
        .describe("Human-readable resource label."),
      events: z
        .array(registeredEventTypeSchema(catalog))
        .min(1)
        .describe(
          "High-signal event names to deliver to this conversation when they occur.",
        ),
      match: registeredEventMatchSchema(),
      intent: z
        .string()
        .trim()
        .min(1)
        .max(4000)
        .describe(
          "Concise reason this conversation wants these events, used when an event arrives.",
        ),
      ttl_ms: z.coerce
        .number()
        .describe(
          "How long to keep the subscription active. Defaults to 14 days and must not exceed 30 days.",
        )
        .optional(),
    })
    .strict();
}

type Input = z.output<ReturnType<typeof inputSchema>>;

const stopWatchingActionSchema = z
  .object({
    execution_tool: z.literal("executeTool"),
    execution_example: z
      .object({
        tool_name: z.literal(STOP_WATCHING_TOOL_NAME),
        arguments: z.object({ id: z.string().min(1) }).strict(),
      })
      .strict(),
  })
  .strict();

// The Watch that a child agent's parent edge makes has no expiry and no
// stop: it lasts as long as the child.
const resultDataSchema = z
  .object({
    id: z.string().min(1),
    subscription_status: z.enum(["active", "cancelled", "completed"]),
    identifier: z.string().min(1),
    events: z.array(z.string().min(1)).min(1),
    match: z.record(z.string(), z.unknown()).optional(),
    expires_at: z.string().datetime().optional(),
    stop_watching: stopWatchingActionSchema.optional(),
    note: z.string().min(1).optional(),
  })
  .strict();

type ResultData = z.output<typeof resultDataSchema>;

const outputSchema = juniorToolOutputSchema.merge(resultDataSchema);

function cleanStrings(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function ttlMs(input: Input): number {
  if (input.ttl_ms === undefined) return RESOURCE_SUBSCRIPTION_DEFAULT_TTL_MS;
  if (!Number.isFinite(input.ttl_ms) || input.ttl_ms <= 0) {
    throw new ToolInputError(
      "ttl_ms must be a positive number of milliseconds. Leave it out to use the default.",
    );
  }
  if (input.ttl_ms > RESOURCE_SUBSCRIPTION_MAX_TTL_MS) {
    throw new ToolInputError(
      `Watches cannot exceed 30 days. Set ttl_ms to at most ${RESOURCE_SUBSCRIPTION_MAX_TTL_MS}.`,
    );
  }
  return input.ttl_ms;
}

type CoveredEvent = { event: string; by: string; reason: string };

/**
 * Split requested events into the ones to watch and the ones that another
 * requested event covers (`coveredBy`). An event is dropped only for a cover
 * that no requested event covers, so a cycle of covers drops nothing.
 */
function dropCoveredEvents(
  catalog: EventCatalog,
  namespace: string,
  events: string[],
): { events: string[]; covered: CoveredEvent[] } {
  const declarations = catalog[namespace]?.events ?? {};
  const requested = new Set(events);
  const isCovered = (event: string) =>
    declarations[event]?.coveredBy?.events.some((cover) =>
      requested.has(cover),
    );
  const covered: CoveredEvent[] = [];
  const kept: string[] = [];
  for (const event of events) {
    const coveredBy = declarations[event]?.coveredBy;
    const by = coveredBy?.events.find(
      (cover) => requested.has(cover) && !isCovered(cover),
    );
    if (by && coveredBy) covered.push({ event, by, reason: coveredBy.reason });
    else kept.push(event);
  }
  return { events: kept, covered };
}

/** Name each requested event that the Watch skips, its cover, and why. */
function coveredEventsNote(covered: CoveredEvent[]) {
  const pairs = covered.map(
    ({ event, by, reason }) => `${event}, because ${by} covers it: ${reason}`,
  );
  return `Not watched: ${pairs.join("; ")}.`;
}

/**
 * A Watch on a Conversation reads its status, so the watcher must be able to
 * read it. "Not found" and "no access" get the same error. A child agent
 * that the watcher started already has its starter's Watch, so this returns
 * that Watch, and the caller adds no second one.
 */
async function findStarterWatch(
  app: Pick<AppContext, "sql" | "stores">,
  watcherConversationId: string,
  conversationId: string,
): Promise<ResultData | undefined> {
  if (
    !(await canReadThread(app.sql.db(), watcherConversationId, conversationId))
  ) {
    throw new ToolInputError(
      `Conversation is not accessible: ${conversationId}. Check identifier, or search Conversations to find one that you can read.`,
    );
  }
  const target = await app.stores.conversations.get({ conversationId });
  return target && watcherStartedThread(target, watcherConversationId)
    ? {
        id: starterWatchId(conversationId),
        subscription_status: "active",
        identifier: conversationId,
        events: [AGENT_UPDATE_EVENT_TYPE],
      }
    : undefined;
}

/** Static definition of `watchEvents` for the deployment event catalog. */
export function watchEventsToolDefinition(catalog: EventCatalog) {
  return zodToolDefinition({
    // The intent is stored for this Conversation's later Turns only.
    guardian: (input: { label: string }) => ({
      target: { ref: `Watch on ${input.label}`, audience: "internal" },
    }),
    annotations: {
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
      readOnlyHint: false,
    },
    description:
      "Watch one plugin resource in the current conversation for a limited time; matching events return to this conversation as updates. Use for watch, notify, or tell-me-when requests. This does not create an event automation or execute a durable automation instruction. A `subscription` in a tool result is already watched. For a `subscribable` result, watch only its suggested_events that serve the intent. Events arrive in later Turns, so end this Turn instead of waiting or polling.",
    inputSchema: inputSchema(catalog),
    outputSchema,
  });
}

/** Create the tool that temporarily watches events in one conversation. */
export function createWatchEventsTool(
  context: ToolRuntimeContext,
  catalog: EventCatalog,
) {
  return zodTool({
    ...watchEventsToolDefinition(catalog),
    async execute(input: Input) {
      const unavailable = eventWatchUnavailable(
        catalog,
        input.namespace,
        input.resource_type,
      );
      if (unavailable) throw new ToolInputError(unavailable);
      const { events, covered } = dropCoveredEvents(
        catalog,
        input.namespace,
        cleanStrings(input.events),
      );
      const intent = input.intent.trim();
      if (!intent) {
        throw new ToolInputError(
          "intent is required. Set intent to why this conversation wants these events.",
        );
      }
      const { match } = requireValidEventTrigger(
        catalog,
        {
          events,
          match: input.match ? declaredEventKeys(input.match) : undefined,
          namespace: input.namespace,
          resourceType: input.resource_type,
        },
        "watch",
      );
      const identifier = requireEventIdentifier(catalog, {
        ...input,
        resourceType: input.resource_type,
      });
      if (
        input.namespace === CORE_EVENT_NAMESPACE &&
        input.resource_type === AGENT_RESOURCE_TYPE
      ) {
        const starterWatch = await findStarterWatch(
          context.app,
          context.conversationId,
          identifier,
        );
        if (starterWatch) return starterWatch;
      }
      const nowMs = Date.now();
      const subscription = await createWatch(context.app, {
        conversationId: context.conversationId,
        creator: context.watchCreator,
        events,
        expiresAtMs: nowMs + ttlMs(input),
        intent,
        label: input.label.trim(),
        ...(match ? { match } : undefined),
        namespace: input.namespace.trim(),
        identifier,
        resourceType: input.resource_type.trim(),
      });
      const details: ResultData = {
        id: subscription.id,
        subscription_status: subscription.status,
        identifier: subscription.identifier,
        events: subscription.events,
        ...(subscription.match
          ? { match: agentEventKeys(subscription.match) }
          : undefined),
        expires_at: new Date(subscription.expiresAtMs).toISOString(),
        stop_watching: {
          execution_tool: "executeTool" as const,
          execution_example: {
            tool_name: STOP_WATCHING_TOOL_NAME,
            arguments: { id: subscription.id },
          },
        },
        ...(covered.length > 0
          ? { note: coveredEventsNote(covered) }
          : undefined),
      };
      return details;
    },
  });
}
