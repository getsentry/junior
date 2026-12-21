import {
  anyResourceMatchFields,
  describeEventTrigger,
  eventTriggerChoices,
  eventTriggerProblems,
  normalizeEventIdentifier,
  normalizeEventMatch,
  agentEventMatchSchema,
  type EventMatchFields,
  type EventTriggerDescription,
  type EventTriggerProblem,
  type EventTriggerSelection,
  type EventTriggerSource,
  type PluginEvents,
  type EventMatch,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";

export type EventResourceTypeLimits = {
  automation?: false;
} & (
  | { watch?: undefined }
  | {
      watch: false;
      watchUnavailableMessage: string;
    }
);

export type EventRegistrationInput = Pick<
  PluginEvents,
  | "events"
  | "resourceTypes"
  | "normalizeIdentifier"
  | "resourceForUrl"
  | "resourceUrl"
> & {
  displayName?: string;
  limits?: Readonly<Record<string, EventResourceTypeLimits>>;
};

type EventRegistration = EventRegistrationInput & {
  anyResourceFields: EventMatchFields;
};

export type EventCatalog = Readonly<Record<string, EventRegistration>>;

const NO_SOURCE: EventTriggerSource = {
  resourceTypes: [],
  events: {},
  anyResourceFields: {},
};

export function eventCatalogEntry(
  registration: EventRegistrationInput,
): EventRegistration {
  return {
    ...registration,
    anyResourceFields: anyResourceMatchFields(registration.resourceTypes),
  };
}

export const CORE_EVENT_NAMESPACE = "junior";

export function hasEventCatalogEntries(catalog: EventCatalog): boolean {
  return Object.keys(catalog).length > 0;
}

export function automationEventCatalog(catalog: EventCatalog): EventCatalog {
  return Object.fromEntries(
    Object.entries(catalog).flatMap(([namespace, registration]) => {
      const resourceTypes = registration.resourceTypes.filter(
        (resourceType) =>
          registration.limits?.[resourceType.type]?.automation !== false,
      );
      if (resourceTypes.length === 0) return [];
      if (resourceTypes.length === registration.resourceTypes.length) {
        return [[namespace, registration]];
      }
      const supported = new Set(
        resourceTypes.flatMap((resourceType) => resourceType.supportedEvents),
      );
      return [
        [
          namespace,
          eventCatalogEntry({
            ...registration,
            resourceTypes,
            events: Object.fromEntries(
              Object.entries(registration.events).filter(([eventType]) =>
                supported.has(eventType),
              ),
            ),
          }),
        ],
      ];
    }),
  );
}

export function eventWatchUnavailable(
  catalog: EventCatalog,
  namespace: string,
  resourceType: string,
): string | undefined {
  const limits = catalog[namespace]?.limits?.[resourceType];
  return limits?.watch === false ? limits.watchUnavailableMessage : undefined;
}

function enumSchema(values: string[], unavailableMessage: string) {
  if (values.length === 0) {
    return z.string().refine(() => false, unavailableMessage);
  }
  return z.enum(values as [string, ...string[]]);
}

export function eventNamespaceSchema(catalog: EventCatalog) {
  return enumSchema(
    Object.keys(catalog).sort(),
    "No event namespaces are enabled.",
  );
}

export function registeredEventTypeSchema(catalog: EventCatalog) {
  return enumSchema(
    [
      ...new Set(
        Object.values(catalog).flatMap((registration) =>
          registration.resourceTypes.flatMap(
            (resourceType) => resourceType.supportedEvents,
          ),
        ),
      ),
    ].sort(),
    "No event types are enabled.",
  );
}

export function registeredResourceTypeSchema(catalog: EventCatalog) {
  return enumSchema(
    [
      ...new Set(
        Object.values(catalog).flatMap((registration) =>
          registration.resourceTypes.map((resourceType) => resourceType.type),
        ),
      ),
    ].sort(),
    "No resource types are enabled.",
  );
}

export function eventGuidance(
  catalog: EventCatalog,
  namespace: string,
  eventType: string,
): string | undefined {
  return catalog[namespace]?.events[eventType]?.guidance;
}

export function isFeedbackEvent(
  catalog: EventCatalog,
  event: { eventType: string; namespace: string },
): boolean {
  return catalog[event.namespace]?.events[event.eventType]?.feedback === true;
}

export function registeredEventMatchSchema() {
  return agentEventMatchSchema
    .optional()
    .describe(
      "Optional filters: exact values for the resource type match_fields, with snake_case keys. A single value must equal the event data. A list means the event value may be any one entry. For a field with list: true, the event value is a list, and it matches when it includes the value or any entry. A field with events is set only on those events, so every selected event must be in that list. Omit a key to ignore it. Unmatched events are dropped with no agent turn.",
    );
}

type RegisteredEventSelection = EventTriggerSelection & {
  namespace: string;
};

export function registeredEventTriggerProblems(
  catalog: EventCatalog,
  selection: RegisteredEventSelection,
  options?: { inputKeys?: boolean },
): EventTriggerProblem[] {
  return eventTriggerProblems(
    catalog[selection.namespace] ?? NO_SOURCE,
    selection,
    options,
  );
}

export function describeRegisteredEventTrigger(
  catalog: EventCatalog,
  selection: RegisteredEventSelection,
): EventTriggerDescription {
  return describeEventTrigger(
    catalog[selection.namespace] ?? NO_SOURCE,
    selection,
  );
}

function uniqueMatchValues(match: EventMatch | undefined) {
  if (!match || Object.keys(match).length === 0) return undefined;
  return Object.fromEntries(
    Object.entries(match).map(([key, value]) => [
      key,
      Array.isArray(value) ? [...new Set(value)] : value,
    ]),
  ) as EventMatch;
}

export function requireValidEventTrigger(
  catalog: EventCatalog,
  selection: RegisteredEventSelection,
  target: "event_automation" | "watch",
  options: { inputKeys: boolean } = { inputKeys: true },
): { match: EventMatch | undefined; exclude: EventMatch | undefined } {
  const fields =
    eventTriggerChoices(catalog[selection.namespace] ?? NO_SOURCE, selection)
      ?.fields ?? {};
  const normalized = {
    ...selection,
    match: normalizeEventMatch(fields, selection.match),
    exclude: normalizeEventMatch(fields, selection.exclude),
  };
  const problems = registeredEventTriggerProblems(catalog, normalized, options);
  if (problems.length > 0) {
    const source =
      catalog[selection.namespace]?.displayName ?? selection.namespace;
    const resource = selection.resourceType
      ? `${source} ${selection.resourceType.replaceAll("_", " ")}`
      : source;
    throw new ToolInputError(
      [
        target === "watch"
          ? `This ${resource} watch cannot be created.`
          : `This ${resource} trigger cannot be saved.`,
        ...problems.map((problem) => problem.message),
      ].join(" "),
    );
  }
  return {
    match: uniqueMatchValues(normalized.match),
    exclude: uniqueMatchValues(normalized.exclude),
  };
}

export function requireEventIdentifier(
  catalog: EventCatalog,
  input: { identifier: string; namespace: string; resourceType: string },
): string {
  const registration = catalog[input.namespace];
  const identifier = normalizeEventIdentifier(registration, input.identifier);
  const resourceTypes = registration?.resourceTypes ?? [];
  const fits = (resourceType: (typeof resourceTypes)[number]) =>
    resourceType.identifier !== undefined &&
    new RegExp(resourceType.identifier.pattern).test(identifier);
  const resourceType = resourceTypes.find(
    (candidate) => candidate.type === input.resourceType,
  );
  if (!resourceType?.identifier || fits(resourceType)) return identifier;
  const fitting = resourceTypes.filter(fits).map((candidate) => candidate.type);
  throw new ToolInputError(
    [
      `Identifier "${identifier}" does not fit resource_type "${input.resourceType}" in namespace "${input.namespace}". Expected format: "${resourceType.identifier.format}".`,
      ...(fitting.length > 0
        ? [
            `If the identifier is correct, use one of these resource_type values: ${fitting.map((type) => `"${type}"`).join(", ")}.`,
          ]
        : []),
    ].join(" "),
  );
}
