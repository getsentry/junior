/**
 * The one check for the events and filters that an event automation trigger
 * or a Watch selects.
 *
 * Core runs it before it saves an event automation or creates a Watch, and to
 * find saved triggers that can no longer work. The dashboard runs it in the
 * editor, so all of them use the same rules.
 */
import {
  agentEventMatchKey,
  type EventMatch,
  type EventMatchFields,
  type EventReach,
  type PluginEventType,
} from "./events";

type EventMatchField = EventMatchFields[string];

/** One reason a selection of events and filters cannot work. */
export interface EventTriggerProblem {
  /**
   * - `unknown_resource_type`: the source has no such enabled resource type.
   * - `unknown_event`: the resource type has no such event.
   * - `identifier_required`: a trigger with no identifier selects an event
   *   that cannot run for every resource.
   * - `filter_required`: a trigger with no identifier selects an event whose
   *   reach names filters, and the trigger sets none of them.
   * - `unknown_field`: the resource type has no such filter. Saved triggers
   *   get this after a plugin renames or removes a filter.
   * - `field_not_set`: a selected event never sets the filter.
   * - `invalid_value`: the filter value has the wrong type or is not allowed.
   * - `conflicting_filter`: `match` and `exclude` share a value of one filter.
   */
  reason:
    | "unknown_resource_type"
    | "unknown_event"
    | "identifier_required"
    | "filter_required"
    | "unknown_field"
    | "field_not_set"
    | "invalid_value"
    | "conflicting_filter";
  /** The filter with the problem. Missing for a resource type or event problem. */
  field?: string | undefined;
  /** Set when the problem is in an `exclude` filter, not a `match` filter. */
  exclude?: true | undefined;
  /** Plain words for the person or agent who changes the selection. */
  message: string;
}

/**
 * The selection to check: one resource type, its events, and its filters.
 * Leave out the resource type for a trigger with no identifier. It runs for
 * every resource of the source that its filters match.
 */
export interface EventTriggerSelection {
  resourceType?: string | undefined;
  events: readonly string[];
  match?: EventMatch | undefined;
  /** Filters that skip an event. See `eventExcluded`. */
  exclude?: EventMatch | undefined;
}

/** The enabled resource types of one source, and the reach of each of its events. */
export interface EventTriggerSource {
  resourceTypes: readonly Pick<
    PluginEventType,
    "type" | "matchFields" | "supportedEvents"
  >[];
  events: Readonly<Record<string, { reach: EventReach }>>;
  /**
   * The filters of every resource type, for a trigger with no identifier.
   * Merge them once with `anyResourceMatchFields` when the catalog is built,
   * not for each check.
   */
  anyResourceFields: EventMatchFields;
}

/** The events of a source that a trigger with no identifier can select. */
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

/** Name filters as the agent writes them when messages are for tool input. */
function filterKeyName(options: { inputKeys?: boolean }) {
  return (key: string) => (options.inputKeys ? agentEventMatchKey(key) : key);
}

/** Return the selected events that never set one filter field. */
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

/** The events and filters that one selection can use. */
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

/**
 * Return the events and filters that a selection can use: those of its
 * resource type, or with no resource type, the events whose reach is not
 * `"resource"`, with the filters of every resource type. Return nothing when the source
 * has no such resource type or cannot run for every resource.
 */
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

/**
 * List why a selection cannot work with the resource types of one source. An
 * empty list means the resource type exists, every selected event is
 * supported, and every selected event can match every filter. A filter on a
 * list field (`list: true`) matches when the event list includes the value.
 * A selection with no resource type can use only events whose reach is not
 * `"resource"`, with the filters of every resource type, and must set one of
 * the filters that the reach of each selected event names.
 * Set `inputKeys` for the agent, so messages name the snake_case
 * `match.<key>` input.
 */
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

/** Check the keys and values of one filter object of a selection. */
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

/**
 * Name each filter that `match` and `exclude` both set to one value. A list
 * field can do both: it then selects events whose list has other entries.
 */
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

/** Name the filters that the selected events need and the trigger does not set. */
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

/** How people see one Event trigger. Each entry is one line of plain text. */
export interface EventTriggerDescription {
  /** Each selected event in plain words, such as "pull request opened". */
  events: string[];
  /** Each filter in plain words. Every filter must match. */
  filters: string[];
  /** Each exclude filter in plain words. Any one skips the event. */
  exclude: string[];
  /** Why the trigger cannot work as saved. Empty when it can. */
  problems: string[];
}

/** Write one event type in plain words: `pull_request.opened` is "pull request opened". */
export function eventTypeText(eventType: string): string {
  return eventType.replaceAll(/[._]/g, " ");
}

/**
 * Write one filter in plain words. A list field (`list: true`) reads
 * "authors includes alice"; other fields read "repo is api or web".
 */
export function eventMatchFilterText(
  key: string,
  field: EventMatchField | undefined,
  value: EventMatch[string],
): string {
  const values = (Array.isArray(value) ? value : [value]).map(String);
  // A list field holds many values, so it "includes" one. Other fields "are" one.
  const verb = field?.list ? "includes" : "is";
  return `${key} ${verb} ${values.join(" or ")}`;
}

/**
 * Describe a selection for the dashboard and Slack, so both show the same
 * words. Pass the selection's source, as for `eventTriggerProblems`. Its
 * problems are the messages of that check.
 */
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

/** Join filters into one line. Every filter must match, so join with "and". */
export function eventTriggerFiltersText(filters: readonly string[]): string {
  return filters.join(" and ");
}

/** Join exclude filters into one line. Any one skips, so join with "or". */
export function eventTriggerExcludeText(exclude: readonly string[]): string {
  return exclude.join(" or ");
}

/**
 * Write a whole trigger as one line, for cards and lists:
 * "Pull request · pull request opened · filters: isDraft is false · skip
 * when: openerUsername is dependabot".
 */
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
