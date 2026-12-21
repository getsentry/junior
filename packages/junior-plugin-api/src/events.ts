import * as z from "zod";
import { objectTypeSchema } from "./object-presentation";

export const EVENT_SUMMARY_MAX_LENGTH = 4_000;
export const EVENT_TEXT_MAX_LENGTH = 8_000;
export const EVENT_DATA_MAX_KEYS = 32;
export const EVENT_DATA_MAX_JSON_BYTES = 4_000;
export const EVENT_GUIDANCE_MAX_LENGTH = 1_000;

export const eventDataSchema = z
  .record(z.string(), z.unknown())
  .superRefine((value, context) => {
    const keys = Object.keys(value);
    if (keys.length > EVENT_DATA_MAX_KEYS) {
      context.addIssue({
        code: "custom",
        message: `Event data may include at most ${EVENT_DATA_MAX_KEYS} keys.`,
      });
    }
    const jsonBytes = new TextEncoder().encode(
      JSON.stringify(value),
    ).byteLength;
    if (jsonBytes > EVENT_DATA_MAX_JSON_BYTES) {
      context.addIssue({
        code: "custom",
        message: `Event data may be at most ${EVENT_DATA_MAX_JSON_BYTES} JSON bytes.`,
      });
    }
  });

export const eventTypeSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_-]*(?:\.[a-z][a-z0-9_-]*)+$/)
  .describe(
    "Canonical dotted event type, such as issue.closed or pull_request.review.changes_requested.",
  );

export const resourceTypeSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]*$/)
  .describe(
    "Canonical plugin-defined resource type, such as issue or pull_request.",
  );

const EVENT_MATCH_FIELD_NAME = /^[a-z][a-zA-Z0-9]*$/;
const AGENT_EVENT_MATCH_KEY = /^[a-z][a-z0-9]*(?:_[a-z][a-z0-9]*)*$/;

export const eventMatchFieldSchema = z
  .object({
    kind: z.enum(["boolean", "string", "number"]),
    description: z.string().trim().min(1).max(200),
    enum: z.array(z.string().min(1)).min(1).optional(),
    list: z.literal(true).optional(),
    case: z.enum(["lower", "upper"]).optional(),
    events: z.array(eventTypeSchema).min(1).optional(),
  })
  .strict()
  .superRefine((field, context) => {
    if (field.enum && field.kind !== "string") {
      context.addIssue({
        code: "custom",
        message: 'Event match field enum requires kind "string".',
        path: ["enum"],
      });
    }
    if (field.case && field.kind !== "string") {
      context.addIssue({
        code: "custom",
        message: 'Event match field case requires kind "string".',
        path: ["case"],
      });
    }
    if (field.list && field.kind === "boolean") {
      context.addIssue({
        code: "custom",
        message: 'Event match field list cannot use kind "boolean".',
        path: ["list"],
      });
    }
  });

export const eventMatchFieldsSchema = z
  .record(z.string().regex(EVENT_MATCH_FIELD_NAME), eventMatchFieldSchema)
  .superRefine((fields, context) => {
    if (Object.keys(fields).length > EVENT_DATA_MAX_KEYS) {
      context.addIssue({
        code: "custom",
        message: `Event match keys may include at most ${EVENT_DATA_MAX_KEYS} keys.`,
      });
    }
  });

function matchSchema(keyPattern: RegExp) {
  return z
    .record(
      z.string().regex(keyPattern),
      z.union([
        z.boolean(),
        z.number().finite(),
        z.string().min(1),
        z.array(z.union([z.number().finite(), z.string().min(1)])).min(1),
      ]),
    )
    .superRefine((match, context) => {
      if (Object.keys(match).length > EVENT_DATA_MAX_KEYS) {
        context.addIssue({
          code: "custom",
          message: `Event match may include at most ${EVENT_DATA_MAX_KEYS} keys.`,
        });
      }
      for (const [key, value] of Object.entries(match)) {
        if (!Array.isArray(value)) continue;
        if (value.some((entry) => typeof entry === "boolean")) {
          context.addIssue({
            code: "custom",
            message: `Event match field "${key}" cannot use a boolean list.`,
            path: [key],
          });
        }
      }
    });
}

export const eventMatchSchema = matchSchema(EVENT_MATCH_FIELD_NAME);

export const agentEventMatchSchema = matchSchema(AGENT_EVENT_MATCH_KEY);

export function agentEventMatchKey(key: string): string {
  return key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
}

function declaredEventMatchKey(key: string): string {
  return key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

function renameMatchKeys<T>(
  match: Readonly<Record<string, T>>,
  rename: (key: string) => string,
): Record<string, T> {
  return Object.fromEntries(
    Object.entries(match).map(([key, value]) => [rename(key), value]),
  );
}

export function agentEventKeys<T>(
  match: Readonly<Record<string, T>>,
): Record<string, T> {
  return renameMatchKeys(match, agentEventMatchKey);
}

export function declaredEventKeys<T>(
  match: Readonly<Record<string, T>>,
): Record<string, T> {
  return renameMatchKeys(match, declaredEventMatchKey);
}

export type EventMatch = z.output<typeof eventMatchSchema>;
export type EventMatchFields = z.output<typeof eventMatchFieldsSchema>;

function sameValues(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
): boolean {
  return (
    left?.length === right?.length &&
    (left ?? []).every((value) => right?.includes(value))
  );
}

export function mergeEventMatchFields(
  ...maps: readonly EventMatchFields[]
): EventMatchFields {
  const merged: EventMatchFields = {};
  for (const fields of maps) {
    for (const [key, field] of Object.entries(fields)) {
      const current = merged[key];
      if (!current) {
        merged[key] = field;
        continue;
      }
      if (
        current.kind !== field.kind ||
        current.list !== field.list ||
        current.case !== field.case ||
        !sameValues(current.enum, field.enum)
      ) {
        throw new Error(
          `Match field "${key}" has a different kind, case, enum, or list in two maps.`,
        );
      }
      if (!current.events || !field.events) {
        throw new Error(
          `Match field "${key}" is in two maps, so each copy must list its events.`,
        );
      }
      merged[key] = {
        ...current,
        events: [...new Set([...current.events, ...field.events])],
      };
    }
  }
  return eventMatchFieldsSchema.parse(merged);
}

export function anyResourceMatchFields(
  resourceTypes: readonly Pick<
    PluginEventType,
    "matchFields" | "supportedEvents"
  >[],
): EventMatchFields {
  return mergeEventMatchFields(
    ...resourceTypes.map((resourceType) =>
      Object.fromEntries(
        Object.entries(resourceType.matchFields ?? {}).map(([key, field]) => [
          key,
          field.events
            ? field
            : { ...field, events: [...resourceType.supportedEvents] },
        ]),
      ),
    ),
  );
}

function stableMatchValue(value: EventMatch[string]): unknown {
  if (!Array.isArray(value)) return value;
  return [...value].sort((left, right) => {
    if (typeof left === "number" && typeof right === "number") {
      return left - right;
    }
    return String(left).localeCompare(String(right));
  });
}

export function stableEventMatchKey(match: EventMatch | undefined): string {
  if (!match || Object.keys(match).length === 0) return "";
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(match)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, value]) => [key, stableMatchValue(value)]),
    ),
  );
}

export function eventMatches(
  match: EventMatch | undefined,
  data: EventData | undefined,
): boolean {
  if (!match || Object.keys(match).length === 0) return true;
  if (!data) return false;
  for (const [key, expected] of Object.entries(match)) {
    const actual = data[key];
    if (actual === undefined) return false;
    const actualValues: unknown[] = Array.isArray(actual) ? actual : [actual];
    const expectedValues: unknown[] = Array.isArray(expected)
      ? expected
      : [expected];
    if (
      !expectedValues.some((value) =>
        actualValues.some((entry) => Object.is(value, entry)),
      )
    ) {
      return false;
    }
  }
  return true;
}

export function eventExcluded(
  exclude: EventMatch | undefined,
  data: EventData | undefined,
): boolean {
  if (!exclude || !data) return false;
  return Object.entries(exclude).some(([key, listed]) => {
    const actual = data[key];
    if (actual === undefined) return false;
    const listedValues: unknown[] = Array.isArray(listed) ? listed : [listed];
    const actualValues: unknown[] = Array.isArray(actual) ? actual : [actual];
    return (
      actualValues.length > 0 &&
      actualValues.every((entry) =>
        listedValues.some((value) => Object.is(value, entry)),
      )
    );
  });
}

export function normalizeEventMatch(
  fields: EventMatchFields,
  match: EventMatch | undefined,
): EventMatch | undefined {
  if (!match) return undefined;
  const toCase = (key: string, value: string | number) => {
    const fieldCase = fields[key]?.case;
    if (typeof value !== "string" || !fieldCase) return value;
    return fieldCase === "lower" ? value.toLowerCase() : value.toUpperCase();
  };
  return Object.fromEntries(
    Object.entries(match).map(([key, value]) => [
      key,
      Array.isArray(value)
        ? value.map((entry) => toCase(key, entry))
        : typeof value === "boolean"
          ? value
          : toCase(key, value),
    ]),
  ) as EventMatch;
}

function isRegExpSource(value: string): boolean {
  try {
    new RegExp(value);
    return true;
  } catch {
    return false;
  }
}

export const eventIdentifierSchema = z
  .object({
    format: z.string().trim().min(1).max(200),
    pattern: z.string().min(1).refine(isRegExpSource, {
      message: "Identifier pattern must be a valid regular expression.",
    }),
  })
  .strict();

export const pluginEventTypeSchema = z
  .object({
    type: resourceTypeSchema,
    identifier: eventIdentifierSchema.optional(),
    supportedEvents: z.array(eventTypeSchema).min(1),
    suggestedEvents: z.array(eventTypeSchema).optional(),
    matchFields: eventMatchFieldsSchema.optional(),
  })
  .strict()
  .superRefine((resourceType, context) => {
    const supported = new Set<string>();
    for (const [index, eventType] of resourceType.supportedEvents.entries()) {
      if (supported.has(eventType)) {
        context.addIssue({
          code: "custom",
          message: `Duplicate supported event type "${eventType}".`,
          path: ["supportedEvents", index],
        });
      }
      supported.add(eventType);
    }
    const suggested = new Set<string>();
    for (const [index, eventType] of (
      resourceType.suggestedEvents ?? []
    ).entries()) {
      if (suggested.has(eventType)) {
        context.addIssue({
          code: "custom",
          message: `Duplicate suggested event type "${eventType}".`,
          path: ["suggestedEvents", index],
        });
      }
      if (!supported.has(eventType)) {
        context.addIssue({
          code: "custom",
          message: `Suggested event type "${eventType}" is not supported.`,
          path: ["suggestedEvents", index],
        });
      }
      suggested.add(eventType);
    }
    for (const [key, field] of Object.entries(resourceType.matchFields ?? {})) {
      for (const [index, eventType] of (field.events ?? []).entries()) {
        if (!supported.has(eventType)) {
          context.addIssue({
            code: "custom",
            message: `Match field "${key}" event type "${eventType}" is not supported.`,
            path: ["matchFields", key, "events", index],
          });
        }
      }
    }
  });

export const eventReachSchema = z.union([
  z.literal("all"),
  z.literal("resource"),
  z
    .object({
      anyOf: z.array(z.string().regex(EVENT_MATCH_FIELD_NAME)).min(1),
    })
    .strict(),
]);

export type EventReach = z.output<typeof eventReachSchema>;

export const pluginEventDeclarationSchema = z
  .object({
    reach: eventReachSchema,
    guidance: z
      .string()
      .trim()
      .min(1)
      .max(EVENT_GUIDANCE_MAX_LENGTH)
      .optional(),
    phrase: z.string().trim().min(1).max(80).optional(),
    coveredBy: z.array(eventTypeSchema).min(1).optional(),
    feedback: z.literal(true).optional(),
  })
  .strict();

export type PluginEventDeclaration = z.output<
  typeof pluginEventDeclarationSchema
>;

export const pluginEventsSchema = z
  .object({
    resourceTypes: z.array(pluginEventTypeSchema).min(1),
    events: z.record(eventTypeSchema, pluginEventDeclarationSchema),
    isEnabled: z.function({ input: [], output: z.boolean() }).optional(),
    normalizeIdentifier: z
      .function({ input: [z.string()], output: z.string() })
      .optional(),
    resourceUrl: z
      .function({
        input: [z.object({ identifier: z.string(), resourceType: z.string() })],
        output: z.string().optional(),
      })
      .optional(),
    resourceForUrl: z
      .function({
        input: [z.string()],
        output: z
          .object({ identifier: z.string(), resourceType: z.string() })
          .optional(),
      })
      .optional(),
  })
  .strict()
  .superRefine((registration, context) => {
    const seen = new Set<string>();
    for (const [index, resourceType] of registration.resourceTypes.entries()) {
      if (seen.has(resourceType.type)) {
        context.addIssue({
          code: "custom",
          message: `Duplicate resource type "${resourceType.type}".`,
          path: ["resourceTypes", index, "type"],
        });
      }
      seen.add(resourceType.type);
    }
    const supported = new Set(
      registration.resourceTypes.flatMap(
        (resourceType) => resourceType.supportedEvents,
      ),
    );
    for (const eventType of supported) {
      if (!registration.events[eventType]) {
        context.addIssue({
          code: "custom",
          message: `Event type "${eventType}" has no declaration in events.`,
          path: ["events"],
        });
      }
    }
    let fields: EventMatchFields;
    try {
      fields = anyResourceMatchFields(registration.resourceTypes);
    } catch (error) {
      context.addIssue({
        code: "custom",
        message: (error as Error).message,
        path: ["resourceTypes"],
      });
      return;
    }
    for (const [eventType, declaration] of Object.entries(
      registration.events,
    )) {
      if (!supported.has(eventType)) {
        context.addIssue({
          code: "custom",
          message: `Declared event type "${eventType}" is not supported.`,
          path: ["events", eventType],
        });
      }
      for (const cover of declaration.coveredBy ?? []) {
        if (!registration.events[cover]) {
          context.addIssue({
            code: "custom",
            message: `Covering event type "${cover}" has no declaration in events.`,
            path: ["events", eventType, "coveredBy"],
          });
        }
      }
      if (typeof declaration.reach === "string") continue;
      for (const filter of declaration.reach.anyOf) {
        if (!fields[filter]?.events?.includes(eventType)) {
          context.addIssue({
            code: "custom",
            message: `Reach filter "${filter}" is not set on "${eventType}".`,
            path: ["events", eventType, "reach", "anyOf"],
          });
        }
      }
    }
  });

export type PluginEventType = z.output<typeof pluginEventTypeSchema>;
export type PluginEvents = z.output<typeof pluginEventsSchema>;

export function normalizeEventIdentifier(
  registration: Pick<PluginEvents, "normalizeIdentifier"> | undefined,
  identifier: string,
): string {
  const trimmed = identifier.trim();
  const normalized = (
    registration?.normalizeIdentifier?.(trimmed) ?? trimmed
  ).trim();
  if (!normalized) {
    throw new Error("Event identifier must not normalize to empty");
  }
  return normalized;
}

export const subscribableResourceSchema = z
  .object({
    identifier: z.string().min(1),
    label: z.string().min(1),
    match: agentEventMatchSchema.optional(),
    namespace: z.string().min(1),
    suggested_events: z.array(eventTypeSchema).optional(),
    supported_events: z.array(eventTypeSchema),
    type: resourceTypeSchema,
  })
  .strict();

export type SubscribableResource = z.output<typeof subscribableResourceSchema>;

export const watchResultSchema = z
  .object({
    events: z.array(eventTypeSchema).min(1),
    id: z.string().min(1),
  })
  .strict();

export type WatchResult = z.output<typeof watchResultSchema>;

export const eventPersonSchema = z.union([
  z
    .object({
      provider: z.string().min(1),
      handle: z.string().min(1),
    })
    .strict(),
  z.object({ email: z.string().trim().min(3) }).strict(),
]);

export type EventPerson = z.output<typeof eventPersonSchema>;

export const eventAuthorSchema = z
  .object({
    handle: z.string().min(1),
    subjectId: z.string().min(1).optional(),
    bot: z.boolean().optional(),
    trusted: z.boolean().optional(),
    text: z
      .string()
      .transform((value) => value.slice(0, EVENT_TEXT_MAX_LENGTH))
      .optional(),
    verifiedEmails: z.array(z.email().max(320)).max(20).optional(),
  })
  .strict();

export type EventAuthor = z.output<typeof eventAuthorSchema>;

export const eventInputSchema = z
  .object({
    objectType: objectTypeSchema.optional(),
    eventKey: z.string().min(1),
    eventType: eventTypeSchema,
    identifier: z.string().min(1),
    occurredAtMs: z.number().finite(),
    terminal: z.boolean().optional(),
    trustedSummary: z
      .string()
      .min(1)
      .transform((value) => value.slice(0, EVENT_SUMMARY_MAX_LENGTH)),
    data: eventDataSchema.optional(),
    untrustedText: z
      .string()
      .transform((value) => value.slice(0, EVENT_TEXT_MAX_LENGTH))
      .optional(),
    people: z.array(eventPersonSchema).max(20).optional(),
    author: eventAuthorSchema.optional(),
    openedBy: eventAuthorSchema.optional(),
  })
  .strict();

export type EventData = z.output<typeof eventDataSchema>;
export type EventInput = z.output<typeof eventInputSchema>;

export const eventSchema = eventInputSchema.extend({
  namespace: z.string().min(1),
});

export type Event = z.output<typeof eventSchema>;

export interface EventPublisher {
  hasMatch?(events: EventInput[]): Promise<boolean>;
  acceptsAuthor?(event: EventInput): Promise<boolean>;
  publish(event: EventInput): Promise<void>;
  neededMatchKeys?(input: {
    data?: EventData;
    eventTypes: string[];
    identifiers: string[];
  }): Promise<string[]>;
}
