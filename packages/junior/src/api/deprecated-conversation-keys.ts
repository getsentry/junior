import * as z from "zod";
import type { SerializedResponse } from "./http";

// Old REST paths, old MCP names, and old `conversation*` keys stay until the
// next release, so clients have time to move. Delete this file then.

/** The old MCP tool name of each renamed operation. */
export const DEPRECATED_OPERATION_NAMES: Readonly<Record<string, string>> = {
  archiveThreads: "archiveConversations",
  cancelThreadWatch: "cancelConversationWatch",
  catchUpOnThread: "catchUpOnConversation",
  continueThreadInSlack: "continueConversationInSlack",
  createThread: "createConversation",
  getThreadOutline: "getConversationOutline",
  inviteToThread: "inviteToConversation",
  joinThread: "joinConversation",
  leaveThread: "leaveConversation",
  listThreadAgents: "listConversationAgents",
  listThreadQuestions: "listConversationQuestions",
  listThreadTodos: "listConversationTodos",
  listThreadWatches: "listConversationWatches",
  listWaitingThreads: "listWaitingConversations",
  markThreadRead: "markConversationRead",
  pinThread: "pinConversation",
  reorderPinnedThreads: "reorderPinnedConversations",
  sendThreadMessage: "sendConversationMessage",
  setThreadAutoArchive: "setConversationAutoArchive",
  stopThread: "stopConversation",
  updateThread: "updateConversation",
};

/** The old key of each renamed input key. */
const DEPRECATED_INPUT_KEYS: Readonly<Record<string, string>> = {
  parentThreadId: "parentConversationId",
  threadId: "conversationId",
  threadIds: "conversationIds",
  threads: "conversations",
};

/** The old base path of the Thread API. */
export const DEPRECATED_THREADS_API_PATH = "/api/conversations";

/**
 * Return the old REST path of an operation path, or `undefined` when the
 * path did not change.
 */
export function deprecatedOperationPath(path: string): string | undefined {
  const old = path
    .replace(/^\/api\/threads(?=\/|$)/, DEPRECATED_THREADS_API_PATH)
    .replace(
      /^\/api\/inbox-items\/waiting-threads$/,
      "/api/inbox-items/waiting-conversations",
    )
    .replaceAll(":threadId", ":conversationId");
  return old === path ? undefined : old;
}

function keySchemas(schema: z.ZodObject): [string, z.core.$ZodType][] {
  // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- `shape` is the Zod object API.
  return Object.entries<z.core.$ZodType>(schema.shape);
}

function isDeprecated(schema: z.core.$ZodType): boolean {
  return z.globalRegistry.get(schema)?.deprecated === true;
}

/** The schema that a wrapper, such as `.optional()`, wraps. */
function wrappedSchema(schema: z.core.$ZodType): z.core.$ZodType | undefined {
  if (
    schema instanceof z.ZodOptional ||
    schema instanceof z.ZodNullable ||
    schema instanceof z.ZodDefault ||
    schema instanceof z.ZodPrefault ||
    schema instanceof z.ZodNonOptional ||
    schema instanceof z.ZodReadonly ||
    schema instanceof z.ZodCatch
  ) {
    return schema.def.innerType;
  }
  if (schema instanceof z.ZodLazy) return schema.def.getter();
  return undefined;
}

/** The keys and values of a plain object, or `undefined` for another value. */
function objectEntries(value: unknown): Map<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? new Map(Object.entries(value))
    : undefined;
}

function threadKey(deprecatedKey: string): string {
  return deprecatedKey
    .replace("Conversation", "Thread")
    .replace("conversation", "thread");
}

/** The union option that a value takes, the same as parsing picks it. */
function unionOption(
  schema: z.ZodUnion,
  value: unknown,
): z.core.$ZodType | undefined {
  if (schema instanceof z.ZodDiscriminatedUnion) {
    const key = schema.def.discriminator;
    const tag = objectEntries(value)?.get(key);
    if (typeof tag !== "string" && typeof tag !== "number") return undefined;
    return schema.options.find((option) =>
      option._zod.propValues?.[key]?.has(tag),
    );
  }
  return schema.options.find((option) => z.safeParse(option, value).success);
}

function filledObject(
  schema: z.ZodObject,
  entries: Map<string, unknown>,
): Record<string, unknown> {
  const children = keySchemas(schema);
  for (const [key, child] of children) {
    if (entries.has(key))
      entries.set(key, filledValue(child, entries.get(key)));
  }
  for (const [key, child] of children) {
    const current = entries.get(threadKey(key));
    if (isDeprecated(child) && current !== undefined) entries.set(key, current);
  }
  return Object.fromEntries(entries);
}

function filledValue(schema: z.core.$ZodType, value: unknown): unknown {
  const inner = wrappedSchema(schema);
  if (inner) return filledValue(inner, value);
  if (schema instanceof z.ZodArray) {
    return Array.isArray(value)
      ? value.map((item) => filledValue(schema.element, item))
      : value;
  }
  if (schema instanceof z.ZodPipe) return filledValue(schema.out, value);
  if (schema instanceof z.ZodIntersection) {
    return filledValue(schema.def.right, filledValue(schema.def.left, value));
  }
  if (schema instanceof z.ZodUnion) {
    const option = unionOption(schema, value);
    return option ? filledValue(option, value) : value;
  }
  const entries = objectEntries(value);
  if (!entries) return value;
  if (schema instanceof z.ZodRecord) {
    return Object.fromEntries(
      [...entries].map(([key, item]) => [
        key,
        filledValue(schema.valueType, item),
      ]),
    );
  }
  return schema instanceof z.ZodObject ? filledObject(schema, entries) : value;
}

/**
 * Fill each old `conversation*` key that `schema` marks deprecated from its
 * `thread*` key, for an MCP client on an old tool name.
 */
export function withDeprecatedConversationKeys(
  schema: z.ZodObject,
  value: Record<string, unknown>,
): Record<string, unknown> {
  return filledObject(schema, new Map(Object.entries(value)));
}

/** Serialize an API response with the old keys filled, for an old path. */
export function serializeWithDeprecatedConversationKeys<
  TSchema extends z.ZodType,
>(
  schema: TSchema,
  serialize: (parsed: z.output<TSchema>) => SerializedResponse = (parsed) => ({
    body: JSON.stringify(parsed),
  }),
): (parsed: z.output<TSchema>) => SerializedResponse {
  return (parsed) => {
    const serialized = serialize(parsed);
    // A serializer can write the body by hand, so fill the JSON it wrote.
    const body: unknown = JSON.parse(serialized.body);
    return {
      ...serialized,
      body: JSON.stringify(filledValue(schema, body)),
    };
  };
}

function movedObject(
  schema: z.ZodObject,
  entries: Map<string, unknown>,
): Record<string, unknown> {
  const children = new Map(keySchemas(schema));
  for (const [key, deprecatedKey] of Object.entries(DEPRECATED_INPUT_KEYS)) {
    const old = entries.get(deprecatedKey);
    if (
      children.has(key) &&
      entries.get(key) === undefined &&
      old !== undefined
    ) {
      entries.set(key, old);
      entries.delete(deprecatedKey);
    }
  }
  for (const [key, child] of children) {
    if (entries.has(key)) entries.set(key, movedValue(child, entries.get(key)));
  }
  return Object.fromEntries(entries);
}

function movedValue(schema: z.core.$ZodType, value: unknown): unknown {
  const inner = wrappedSchema(schema);
  if (inner) return movedValue(inner, value);
  if (schema instanceof z.ZodArray) {
    return Array.isArray(value)
      ? value.map((item) => movedValue(schema.element, item))
      : value;
  }
  if (schema instanceof z.ZodPipe) return movedValue(schema.in, value);
  const entries = objectEntries(value);
  return entries && schema instanceof z.ZodObject
    ? movedObject(schema, entries)
    : value;
}

/**
 * Move each old input key to its new key, at any depth, where `schema` takes
 * the new key and the input does not set it.
 */
export function withThreadInputKeys(
  schema: z.ZodObject,
  input: Record<string, unknown>,
): Record<string, unknown> {
  return movedObject(schema, new Map(Object.entries(input)));
}

/**
 * Return a renamed input key that `schema` requires and `input` lacks. A
 * schema from `withDeprecatedInputKeys` lets the key be unset.
 */
export function missingThreadInputKey(
  schema: z.ZodObject,
  input: Record<string, unknown>,
): string | undefined {
  const children = new Map(keySchemas(schema));
  return Object.keys(DEPRECATED_INPUT_KEYS).find((key) => {
    const child = children.get(key);
    return (
      child !== undefined &&
      input[key] === undefined &&
      !z.safeParse(child, undefined).success
    );
  });
}

/**
 * Let a schema also take the old input keys: each renamed key turns
 * optional, and its old key joins it. Callers move the old keys with
 * `withThreadInputKeys` and check `missingThreadInputKey`.
 */
export function withDeprecatedInputKeys(schema: z.ZodObject): z.ZodObject {
  const children = keySchemas(schema).filter(
    ([, child]) => !isDeprecated(child),
  );
  if (!children.some(([key]) => key in DEPRECATED_INPUT_KEYS)) return schema;
  return z.object(
    Object.fromEntries(
      children.flatMap(([key, child]) => {
        const deprecatedKey = DEPRECATED_INPUT_KEYS[key];
        if (!deprecatedKey) return [[key, child]];
        return [
          [key, z.optional(child)],
          [deprecatedKey, z.optional(child).meta({ deprecated: true })],
        ];
      }),
    ),
  );
}

function deprecatedInputObject(schema: z.ZodObject): z.ZodObject {
  return z.object(
    Object.fromEntries(
      keySchemas(schema)
        .filter(([, child]) => !isDeprecated(child))
        .map(([key, child]) => [
          DEPRECATED_INPUT_KEYS[key] ?? key,
          deprecatedInputType(child),
        ]),
    ),
  );
}

function deprecatedInputType(schema: z.core.$ZodType): z.core.$ZodType {
  let renamed: z.ZodType;
  if (schema instanceof z.ZodObject) {
    renamed = deprecatedInputObject(schema);
  } else if (schema instanceof z.ZodArray) {
    renamed = z.array(deprecatedInputType(schema.element));
  } else if (schema instanceof z.ZodOptional) {
    renamed = z.optional(deprecatedInputType(schema.def.innerType));
  } else if (schema instanceof z.ZodNullable) {
    renamed = z.nullable(deprecatedInputType(schema.def.innerType));
  } else {
    return schema;
  }
  // A description lives in the metadata of the schema that it was set on.
  const meta = z.globalRegistry.get(schema);
  return meta ? renamed.meta(meta) : renamed;
}

/**
 * Rename the input keys of a schema to their old keys at any depth, for an
 * old MCP name. It lists the old keys only: callers move them back with
 * `withThreadInputKeys` and check `missingThreadInputKey`.
 */
export function deprecatedInputSchema(schema: z.ZodObject): z.ZodObject {
  const renamed = deprecatedInputObject(schema);
  const meta = z.globalRegistry.get(schema);
  return meta ? renamed.meta(meta) : renamed;
}
