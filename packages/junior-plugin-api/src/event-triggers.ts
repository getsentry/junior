import {
  agentEventMatchKey,
  type EventMatch,
  type EventMatchFields,
  type EventReach,
  type PluginEventType,
} from "./events";

type EventMatchField = EventMatchFields[string];

export interface EventTriggerProblem {
  reason:
    | "unknown_resource_type"
    | "unknown_event"
    | "identifier_required"
    | "filter_required"
    | "unknown_field"
    | "field_not_set"
    | "invalid_value"
    | "conflicting_filter";
  field?: string | undefined;
  exclude?: true | undefined;
  message: string;
}

export interface EventTriggerSelection {
  resourceType?: string | undefined;
  events: readonly string[];
  match?: EventMatch | undefined;
  exclude?: EventMatch | undefined;
}

export interface EventTriggerSource {
  resourceTypes: readonly Pick<
    PluginEventType,
    "type" | "matchFields" | "supportedEvents"
  >[];
  events: Readonly<Record<string, { reach: EventReach }>>;
  anyResourceFields: EventMatchFields;
}

export function anyResourceEvents(source: EventTriggerSource): string[] {
  return Object.entries(source.events)
    .filter(([, declaration]) => declaration.reach !== "resource")
    .map(([eventType]) => eventType)
    .sort();
}

function quoted(values: readonly string[]): string {
  return values.map((value) => `"${value}"`).join(", ");
}

function kindWords(kind: EventMatchField["kind"]): string {
  if (kind === "boolean") return "true or false";
  if (kind === "number") return "a number";
  return "text";
}

function filterKeyName(options: { inputKeys?: boolean }) {
  return (key: string) => (options.inputKeys ? agentEventMatchKey(key) : key);
}

export function eventsWithoutMatchField(
  field: Pick<EventMatchField, "events">,
  events: readonly string[],
): string[] {
  const setBy = field.events;
  if (!setBy) return [];
  return events.filter((eventType) => !setBy.includes(eventType));
}

function valueProblem(
  filter: string,
  field: EventMatchField,
  value: EventMatch[string],
): string | undefined {
  if (Array.isArray(value) && field.kind === "boolean") {
    return `${filter} takes one true or false value, not a list.`;
  }
  const values = Array.isArray(value) ? value : [value];
  if (values.some((entry) => typeof entry !== field.kind)) {
    return Array.isArray(value)
      ? `Each ${filter} value must be ${kindWords(field.kind)}.`
      : `${filter} must be ${kindWords(field.kind)}.`;
  }
  const allowed = field.enum;
  const notAllowed = allowed
    ? values.find((entry) => !allowed.includes(String(entry)))
    : undefined;
  if (allowed && notAllowed !== undefined) {
    return `${filter} cannot be "${notAllowed}". Use one of: ${quoted(allowed)}.`;
  }
  return undefined;
}

function selectionScope(
  source: EventTriggerSource,
  selection: Pick<EventTriggerSelection, "resourceType">,
):
  | {
      events: readonly string[];
      fields: EventMatchFields;
      owner: "resource type" | "source";
    }
  | EventTriggerProblem {
  if (selection.resourceType === undefined) {
    const events = anyResourceEvents(source);
    if (events.length === 0) {
      return {
        reason: "identifier_required",
        message:
          "This source cannot run for every resource. Set a resource type and an identifier.",
      };
    }
    return { events, fields: source.anyResourceFields, owner: "source" };
  }
  const resourceType = source.resourceTypes.find(
    (candidate) => candidate.type === selection.resourceType,
  );
  if (!resourceType) {
    return {
      reason: "unknown_resource_type",
      message: `"${selection.resourceType}" is not an enabled resource type. Use one of: ${quoted(source.resourceTypes.map((candidate) => candidate.type))}.`,
    };
  }
  return {
    events: resourceType.supportedEvents,
    fields: resourceType.matchFields ?? {},
    owner: "resource type",
  };
}

export function eventTriggerChoices(
  source: EventTriggerSource,
  selection: Pick<EventTriggerSelection, "resourceType">,
): { events: readonly string[]; fields: EventMatchFields } | undefined {
  if (source.resourceTypes.length === 0) return undefined;
  const scope = selectionScope(source, selection);
  return "reason" in scope
    ? undefined
    : { events: scope.events, fields: scope.fields };
}

export function eventTriggerProblems(
  source: EventTriggerSource,
  selection: EventTriggerSelection,
  options: { inputKeys?: boolean } = {},
): EventTriggerProblem[] {
  if (source.resourceTypes.length === 0) {
    return [
      {
        reason: "unknown_resource_type",
        message: "The plugin for this source is not enabled.",
      },
    ];
  }
  const scope = selectionScope(source, selection);
  if ("reason" in scope) return [scope];
  const problems: EventTriggerProblem[] = [];
  const events = selection.events.filter((eventType) =>
    scope.events.includes(eventType),
  );
  for (const eventType of selection.events) {
    if (events.includes(eventType)) continue;
    const anySupports = source.resourceTypes.some((resourceType) =>
      resourceType.supportedEvents.includes(eventType),
    );
    problems.push(
      selection.resourceType === undefined && anySupports
        ? {
            reason: "identifier_required",
            message: `"${eventType}" cannot run for every resource. Set a resource type and an identifier, or use one of: ${quoted(scope.events)}.`,
          }
        : {
            reason: "unknown_event",
            message: `"${eventType}" is not an event for this ${scope.owner}. Use one of: ${quoted(scope.events)}.`,
          },
    );
  }
  problems.push(
    ...filterProblems(scope, events, selection.match, "match", options),
    ...filterProblems(scope, events, selection.exclude, "exclude", options),
    ...conflictProblems(scope.fields, selection, options),
  );
  if (selection.resourceType === undefined) {
    problems.push(
      ...requiredFilterProblems(source, events, selection, options),
    );
  }
  return problems;
}

function filterProblems(
  scope: { fields: EventMatchFields; owner: string },
  events: readonly string[],
  filters: EventMatch | undefined,
  kind: "match" | "exclude",
  options: { inputKeys?: boolean },
): EventTriggerProblem[] {
  const name = filterKeyName(options);
  const marker = kind === "exclude" ? { exclude: true as const } : undefined;
  const fieldNames = Object.keys(scope.fields).map(name);
  const problems: EventTriggerProblem[] = [];
  for (const [key, value] of Object.entries(filters ?? {})) {
    const filter = options.inputKeys
      ? `Filter "${name(key)}" (${kind}.${name(key)})`
      : kind === "exclude"
        ? `Exclude filter "${key}"`
        : `Filter "${key}"`;
    const field = scope.fields[key];
    if (!field) {
      problems.push({
        reason: "unknown_field",
        field: key,
        ...marker,
        message:
          fieldNames.length === 0
            ? `${filter} does not exist. This ${scope.owner} has no filters, so remove it.`
            : `${filter} does not exist for this ${scope.owner}. Remove it, or use one of: ${quoted(fieldNames)}.`,
      });
      continue;
    }
    const missing = eventsWithoutMatchField(field, events);
    if (missing.length > 0) {
      problems.push({
        reason: "field_not_set",
        field: key,
        ...marker,
        message: `${filter} is not set on ${quoted(missing)}, so it never ${kind === "exclude" ? "skips" : "matches"} those events. Remove the filter or those events.`,
      });
    }
    const invalid = valueProblem(filter, field, value);
    if (invalid) {
      problems.push({
        reason: "invalid_value",
        field: key,
        ...marker,
        message: invalid,
      });
    }
  }
  return problems;
}

function conflictProblems(
  fields: EventMatchFields,
  selection: EventTriggerSelection,
  options: { inputKeys?: boolean },
): EventTriggerProblem[] {
  const name = filterKeyName(options);
  const problems: EventTriggerProblem[] = [];
  for (const [key, excluded] of Object.entries(selection.exclude ?? {})) {
    const matched = selection.match?.[key];
    if (matched === undefined || fields[key]?.list) continue;
    const excludedValues: unknown[] = [excluded].flat();
    const shared = [matched]
      .flat()
      .filter((value) =>
        excludedValues.some((entry) => Object.is(entry, value)),
      );
    if (shared.length === 0) continue;
    problems.push({
      reason: "conflicting_filter",
      field: key,
      exclude: true,
      message: `Filter "${name(key)}" cannot both select and exclude ${quoted(shared.map(String))}. Remove ${shared.length === 1 ? "that value" : "those values"} from one of them.`,
    });
  }
  return problems;
}

function requiredFilterProblems(
  source: EventTriggerSource,
  events: readonly string[],
  selection: EventTriggerSelection,
  options: { inputKeys?: boolean },
): EventTriggerProblem[] {
  const missing = new Map<string, { anyOf: string[]; events: string[] }>();
  for (const eventType of events) {
    const reach = source.events[eventType]?.reach;
    if (typeof reach !== "object") continue;
    if (reach.anyOf.some((filter) => selection.match?.[filter] !== undefined)) {
      continue;
    }
    const key = [...reach.anyOf].sort().join(",");
    const entry = missing.get(key) ?? { anyOf: reach.anyOf, events: [] };
    entry.events.push(eventType);
    missing.set(key, entry);
  }
  const name = filterKeyName(options);
  const inputKey = (filter: string) =>
    options.inputKeys ? ` (match.${name(filter)})` : "";
  return [...missing.values()].map(({ anyOf, events: requiredBy }) => ({
    reason: "filter_required",
    field: anyOf[0],
    message:
      anyOf.length === 1
        ? `This trigger needs a "${name(anyOf[0]!)}" filter${inputKey(anyOf[0]!)}, because ${quoted(requiredBy)} cannot run for every resource.`
        : `This trigger needs one of these filters: ${anyOf.map((filter) => `"${name(filter)}"${inputKey(filter)}`).join(", ")}, because ${quoted(requiredBy)} cannot run for every resource.`,
  }));
}

export interface EventTriggerDescription {
  events: string[];
  filters: string[];
  exclude: string[];
  problems: string[];
}

export function eventTypeText(eventType: string): string {
  return eventType.replaceAll(/[._]/g, " ");
}

export function eventMatchFilterText(
  key: string,
  field: EventMatchField | undefined,
  value: EventMatch[string],
): string {
  const values = (Array.isArray(value) ? value : [value]).map(String);
  const verb = field?.list ? "includes" : "is";
  return `${key} ${verb} ${values.join(" or ")}`;
}

export function describeEventTrigger(
  source: EventTriggerSource,
  selection: EventTriggerSelection,
): EventTriggerDescription {
  const fields = eventTriggerChoices(source, selection)?.fields ?? {};
  return {
    events: selection.events.map(eventTypeText),
    filters: Object.entries(selection.match ?? {}).map(([key, value]) =>
      eventMatchFilterText(key, fields[key], value),
    ),
    exclude: Object.entries(selection.exclude ?? {}).map(([key, value]) =>
      eventMatchFilterText(key, fields[key], value),
    ),
    problems: eventTriggerProblems(source, selection).map(
      (problem) => problem.message,
    ),
  };
}

export function eventTriggerFiltersText(filters: readonly string[]): string {
  return filters.join(" and ");
}

export function eventTriggerExcludeText(exclude: readonly string[]): string {
  return exclude.join(" or ");
}

export function eventTriggerText(
  resource: string,
  description: Pick<EventTriggerDescription, "events" | "filters" | "exclude">,
): string {
  return [
    resource,
    description.events.join(", "),
    ...(description.filters.length > 0
      ? [`filters: ${eventTriggerFiltersText(description.filters)}`]
      : []),
    ...(description.exclude.length > 0
      ? [`skip when: ${eventTriggerExcludeText(description.exclude)}`]
      : []),
  ].join(" · ");
}
