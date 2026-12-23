import type { ObjectCardsContext } from "@/chat/object-cards/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { BaseContext } from "@/base-context";
import type { AnnotatedObject } from "@sentry/junior-plugin-api";
import {
  agentEventKeys,
  agentEventMatchSchema,
  type EventMatch,
  type EventTriggerDescription,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { getDashboardTaskLink } from "@/chat/dashboard-link";
import type { StoredEventAutomation } from "@/automations/events/store";
import type { EventAutomation } from "@/automations/events/types";
import {
  eventNamespaceSchema,
  automationEventCatalog,
  describeRegisteredEventTrigger,
  registeredEventTypeSchema,
  registeredEventMatchSchema,
  registeredEventTriggerProblems,
  requireEventIdentifier,
  requireValidEventTrigger,
  type EventCatalog,
} from "@/chat/events/catalog";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import {
  saveAutomationCardResult,
  automationResultFields,
  automationResultFieldSchemas,
} from "@/automations/result";
import { automationTaskSchema } from "@/db/automation-task";

export const compactEventAutomationResultSchema = z
  .object({
    type: z.literal("event"),
    id: z.string().min(1),
    status: z.enum(["active", "blocked", "paused", "deleted"]),
    status_reason: z.string().nullable(),
    title: z.string().min(1).nullable(),
    url: z.string().url().nullable(),
    task: automationTaskSchema,
    trigger: z
      .object({
        namespace: z.string().min(1),
        identifier: z.string().min(1).nullable(),
        resource_type: z.string().min(1).nullable(),
        label: z.string().min(1),
        events: z.array(z.string().min(1)).min(1),
        match: z.record(z.string(), z.unknown()).optional(),
        exclude: z.record(z.string(), z.unknown()).optional(),
        available: z.boolean(),
        problems: z.array(z.string().min(1)).min(1).optional(),
      })
      .strict(),
    ...automationResultFieldSchemas,
  })
  .strict();

function eventTriggerSourceFields(catalog: EventCatalog) {
  const plugins = automationEventCatalog(catalog);
  return {
    namespace: eventNamespaceSchema(plugins).describe(
      "Plugin namespace of the events, from searchEventTypes.",
    ),
    label: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .describe(
        "Short label of what the trigger watches, such as GitHub PR getsentry/junior#123.",
      ),
    events: z
      .array(registeredEventTypeSchema(plugins))
      .min(1)
      .describe("Event types that start a run, from searchEventTypes."),
  };
}

export function registeredEventAutomationTriggerSchema(catalog: EventCatalog) {
  return z
    .object({
      ...eventTriggerSourceFields(catalog),
      match: registeredEventMatchSchema().describe(
        "Filters that select the events, from the match_fields of the namespace. Use the match of a subscribable tool result to select one resource, such as { repo, pull_request } for one pull request. Leave it out to run for every resource, when the reach of each event allows that. A single value must equal the event data. A list means the event value may be any one entry. For a field with list: true, the event value is a list, and it matches when it includes the value or any entry.",
      ),
      exclude: agentEventMatchSchema
        .optional()
        .describe(
          "Filters that skip events, with the same keys and values as match. Any one skips the event; a list event value is skipped only when every entry is listed. Use it to filter out a resource, such as one alert rule or project.",
        ),
    })
    .strict();
}

const eventMatchChangesSchema = z
  .record(
    agentEventMatchSchema.keyType,
    z.union([agentEventMatchSchema.valueType, z.null()]),
  )
  .optional()
  .describe(
    "Filter changes, from the match_fields of the namespace. A value sets the filter, null removes it, and a filter that is left out keeps its saved value. When the namespace changes, the saved filters are dropped.",
  );

export function registeredEventAutomationTriggerChangesSchema(
  catalog: EventCatalog,
) {
  const { namespace, label, events } = eventTriggerSourceFields(catalog);
  return registeredEventAutomationTriggerSchema(catalog).extend({
    namespace: namespace
      .describe(
        "Plugin namespace of the events. Omit to keep the saved namespace. A new namespace also needs label and events, and drops the saved filters.",
      )
      .optional(),
    label: label
      .describe("Short label of the trigger. Omit to keep the saved label.")
      .optional(),
    events: events
      .describe(
        "Event types that start a run. They replace the saved list. Omit to keep the saved events.",
      )
      .optional(),
    match: eventMatchChangesSchema,
    exclude: eventMatchChangesSchema.describe(
      "Exclude filter changes, keyed like match. A value sets the filter, null removes it, and one left out keeps its saved value. Any one skips the event, such as to filter out one alert rule or project.",
    ),
  });
}

export function changedEventMatch(
  saved: EventMatch | undefined,
  sameNamespace: boolean,
  changes: z.output<typeof eventMatchChangesSchema>,
): EventMatch | undefined {
  const match: EventMatch = { ...(sameNamespace ? saved : undefined) };
  for (const [key, value] of Object.entries(changes ?? {})) {
    if (value === null) delete match[key];
    else match[key] = value;
  }
  return Object.keys(match).length > 0 ? match : undefined;
}

export function requireEventAutomationTrigger(
  catalog: EventCatalog,
  input: {
    events: readonly string[];
    identifier?: string | null | undefined;
    label: string;
    match?: EventAutomation["trigger"]["match"] | undefined;
    exclude?: EventAutomation["trigger"]["exclude"] | undefined;
    namespace: string;
    resourceType?: string | null | undefined;
  },
  options?: { inputKeys: boolean },
): EventAutomation["trigger"] {
  const identifier = input.identifier ?? undefined;
  const resourceType = input.resourceType ?? undefined;
  if ((identifier === undefined) !== (resourceType === undefined)) {
    throw new ToolInputError(
      "Set both resource_type and identifier for one resource, or leave out both to run for every resource.",
    );
  }
  const events = [...new Set(input.events)];
  const { match, exclude } = requireValidEventTrigger(
    automationEventCatalog(catalog),
    {
      namespace: input.namespace,
      resourceType,
      events,
      match: input.match,
      exclude: input.exclude,
    },
    "event_automation",
    options,
  );
  return {
    namespace: input.namespace,
    ...(identifier !== undefined && resourceType !== undefined
      ? {
          identifier: requireEventIdentifier(catalog, {
            identifier,
            namespace: input.namespace,
            resourceType,
          }),
          resourceType,
        }
      : undefined),
    label: input.label,
    events,
    ...(match ? { match } : undefined),
    ...(exclude ? { exclude } : undefined),
  };
}

export function describeEventAutomationTrigger(
  trigger: EventAutomation["trigger"],
  catalog: EventCatalog,
): EventTriggerDescription {
  return describeRegisteredEventTrigger(
    automationEventCatalog(catalog),
    trigger,
  );
}

export function compactEventAutomation(
  app: Pick<BaseContext, "config">,
  task: StoredEventAutomation,
  catalog: EventCatalog,
  isCreator: boolean,
) {
  const problems = registeredEventTriggerProblems(
    automationEventCatalog(catalog),
    task.trigger,
    { inputKeys: true },
  ).map((problem) => problem.message);
  return compactEventAutomationResultSchema.parse({
    type: "event",
    id: task.id,
    status: task.status,
    status_reason: task.statusReason ?? null,
    title: task.title?.trim() || null,
    url: getDashboardTaskLink(app, task.id) ?? null,
    task: task.task,
    trigger: {
      namespace: task.trigger.namespace,
      identifier: task.trigger.identifier ?? null,
      resource_type: task.trigger.resourceType ?? null,
      label: task.trigger.label,
      events: task.trigger.events,
      ...(task.trigger.match
        ? { match: agentEventKeys(task.trigger.match) }
        : undefined),
      ...(task.trigger.exclude
        ? { exclude: agentEventKeys(task.trigger.exclude) }
        : undefined),
      available: problems.length === 0,
      ...(problems.length > 0 ? { problems } : undefined),
    },
    ...automationResultFields(task, isCreator),
  });
}

export async function eventAutomationToolResult(
  app: ObjectCardsContext &
    Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins" | "coreRegistrations">,
  threadId: string,
  task: StoredEventAutomation,
  catalog: EventCatalog,
  isCreator: boolean,
  action: AnnotatedObject["action"],
) {
  return saveAutomationCardResult(
    app,
    threadId,
    compactEventAutomation(app, task, catalog, isCreator),
    { task: task.task, fallbackTitle: "Event automation" },
    action,
  );
}
