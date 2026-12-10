import * as z from "zod";
import type { PluginEmbedder } from "@sentry/junior-plugin-api";
import {
  KNOWN_CONVERSATION_EVENT_TYPES,
  MAX_CONVERSATION_EVENT_SEQ,
  type ConversationEvent,
} from "@/conversations/history";
import {
  assertCanReadConversationEvents,
  stripReplacementHistory,
} from "@/conversations/event-access";
import {
  DEFAULT_EVENT_SEARCH_LIMIT,
  searchConversationEventText,
} from "@/conversations/event-search";
import {
  conversationEventText,
  conversationEventToolCalls,
} from "@/conversations/event-text";
import { CONVERSATIONS_TOOL_SOURCE } from "@/conversations/tool-source";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool, zodToolDefinition } from "@/chat/tool-support/zod-tool";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";

const MAX_LIMIT = 100;
const MAX_EVENT_DATA_BYTES = 4_000;
const MAX_EVENT_TEXT_CHARS = 2_000;
const MAX_ARGUMENT_STRING_CHARS = 200;
const MAX_IDENTITY_CHARS = 256;
const MAX_QUERY_CHARS = 200;
const textEncoder = new TextEncoder();

const knownEventTypeSchema = z.enum(KNOWN_CONVERSATION_EVENT_TYPES);

const toolCallSchema = z
  .object({
    id: z.string().describe("Tool call ID. Its result has it as tool_call_id."),
    name: z.string().describe("Tool name."),
    arguments: z
      .record(z.string(), z.unknown())
      .describe("Call arguments. A cut string value ends with a cut marker."),
  })
  .strict();

const projectedEventSchema = z
  .object({
    seq: z
      .number()
      .int()
      .nonnegative()
      .describe("Stable event position for pagination."),
    created_at: z.iso.datetime().describe("When the event was recorded."),
    type: z.string().min(1).describe("Event type."),
    role: z
      .enum(["user", "assistant", "system"])
      .optional()
      .describe("Who wrote a message event."),
    message_id: z.string().min(1).optional(),
    text: z
      .string()
      .optional()
      .describe(
        "What a person or the agent wrote, or a tool result, without reasoning, tool calls, or runtime context. Cut text ends with a marker that gives the readConversationEvent call for the rest.",
      ),
    tool_calls: z
      .array(toolCallSchema)
      .optional()
      .describe("Tool calls of an agent message, in order."),
    tool_call_id: z
      .string()
      .min(1)
      .optional()
      .describe("Tool call that a tool result answers."),
    tool_name: z.string().min(1).optional(),
    is_error: z
      .literal(true)
      .optional()
      .describe("The tool result is an error."),
    data: z
      .record(z.string(), z.unknown())
      .optional()
      .describe(
        "Bounded data of an event type without text. Read an omitted payload with readConversationEvent.",
      ),
    excerpt: z
      .string()
      .optional()
      .describe("Event text around the best query match."),
  })
  .strict();

const searchConversationEventsOutputSchema = juniorToolOutputSchema.extend({
  conversation_id: z.string().min(1),
  events: z
    .array(projectedEventSchema)
    .describe("Best match first for a query, else in seq order."),
  has_older: z
    .boolean()
    .optional()
    .describe("Whether matching older events exist. Omitted for a query."),
  has_newer: z
    .boolean()
    .optional()
    .describe("Whether matching newer events exist. Omitted for a query."),
});

export const searchConversationEventsToolDefinition = zodToolDefinition({
  description:
    "Search the durable event log for one conversation, including messages, agent history, tool results, and compactions, across every history version. Finds events by words or meaning, or pages them in seq order. Defaults to the current conversation. Outside the current conversation tree, only retained public conversations are accessible.",
  exposure: "deferred",
  source: CONVERSATIONS_TOOL_SOURCE,
  annotations: {
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
    readOnlyHint: true,
  },
  inputSchema: z
    .object({
      conversation_id: z
        .string()
        .trim()
        .min(1)
        .nullable()
        .describe(
          "Conversation ID to search. Omit or null for the current conversation.",
        )
        .optional(),
      query: z
        .string()
        .trim()
        .min(1)
        .max(MAX_QUERY_CHARS)
        .nullable()
        .describe(
          "Words or meaning to find in messages, agent history, and tool calls and results, such as a path, URL, id, or name. Any word may match. Omit or null to page in seq order.",
        )
        .optional(),
      after_seq: z
        .number()
        .int()
        .nonnegative()
        .max(MAX_CONVERSATION_EVENT_SEQ)
        .nullable()
        .describe(
          "Exclusive lower bound on event seq. Without a query, returns the oldest events after it.",
        )
        .optional(),
      before_seq: z
        .number()
        .int()
        .nonnegative()
        .max(MAX_CONVERSATION_EVENT_SEQ)
        .nullable()
        .describe(
          "Exclusive upper bound on event seq. Without a query, returns the newest events before it. Omit both bounds for the newest events.",
        )
        .optional(),
      limit: z
        .number()
        .int()
        .min(1)
        .max(MAX_LIMIT)
        .nullable()
        .describe(
          `Maximum events. Default ${DEFAULT_EVENT_SEARCH_LIMIT}; max ${MAX_LIMIT}.`,
        )
        .optional(),
      types: z
        .array(knownEventTypeSchema)
        .min(1)
        .nullable()
        .describe("Event types to include; omit for all types.")
        .optional(),
    })
    .strict(),
  outputSchema: searchConversationEventsOutputSchema,
});

/** Create a deferred tool that searches one conversation's durable event log. */
export function createSearchConversationEventsTool(
  context: ToolRuntimeContext,
  options: {
    /** Embeds a query to also match events by meaning. */
    embedder?: PluginEmbedder;
  } = {},
) {
  return zodTool({
    ...searchConversationEventsToolDefinition,
    execute: async (input) => {
      const currentConversationId = context.conversationId;
      const conversationId =
        input.conversation_id?.trim() || currentConversationId;
      const afterSeq = input.after_seq ?? undefined;
      const beforeSeq = input.before_seq ?? undefined;
      const limit = input.limit ?? DEFAULT_EVENT_SEARCH_LIMIT;
      const types = input.types ?? undefined;
      if (
        afterSeq !== undefined &&
        beforeSeq !== undefined &&
        afterSeq >= beforeSeq
      ) {
        throw new ToolInputError(
          "after_seq must be less than before_seq when both are provided",
        );
      }

      await assertCanReadConversationEvents(context, conversationId);
      const otherConversationId =
        conversationId === currentConversationId ? undefined : conversationId;

      const query = input.query ?? undefined;
      if (query) {
        const matches = await searchConversationEventText(
          context.app.sql.db(),
          {
            conversationId,
            limit,
            query,
            ...(conversationId === currentConversationId && context.turnId
              ? { currentTurnId: context.turnId }
              : undefined),
            ...(afterSeq === undefined ? undefined : { afterSeq }),
            ...(beforeSeq === undefined ? undefined : { beforeSeq }),
            ...(types === undefined ? undefined : { types }),
            ...(options.embedder ? { embedder: options.embedder } : undefined),
          },
        );
        return {
          conversation_id: conversationId,
          events: matches.map((match) => ({
            ...projectEvent(match.event, {
              omitPayload: true,
              otherConversationId,
            }),
            excerpt: match.excerpt,
          })),
        };
      }

      const page = await context.app.stores.events.query(conversationId, {
        limit,
        ...(afterSeq === undefined ? undefined : { afterSeq }),
        ...(beforeSeq === undefined ? undefined : { beforeSeq }),
        ...(types === undefined ? undefined : { types }),
      });
      return {
        conversation_id: conversationId,
        events: page.events.map((event) =>
          projectEvent(event, { otherConversationId }),
        ),
        has_older: page.hasOlder,
        has_newer: page.hasNewer,
      };
    },
  });
}

// Stored agent messages carry thinking signatures, usage, and provider fields
// that cost tokens and tell the model nothing. Events with text show it, their
// tool calls, and the fields that link them, and nothing else.
function projectEvent(
  event: ConversationEvent,
  options: {
    omitPayload?: boolean;
    /** Set when the event is not in the current conversation. */
    otherConversationId?: string | undefined;
  },
) {
  const { data } = event;
  const envelope = {
    seq: event.seq,
    created_at: new Date(event.createdAtMs).toISOString(),
    type: data.type,
  };
  const fullText = conversationEventText(data);
  if (fullText === undefined) {
    const { type: _type, ...rest } = stripReplacementHistory(data);
    return { ...envelope, data: boundEventData(rest, options) };
  }

  const fields = {
    ...envelope,
    ...(data.type === "message" || data.type === "message_updated"
      ? { role: data.role, message_id: data.messageId }
      : undefined),
    ...(data.type === "tool_result"
      ? {
          ...identityField("tool_call_id", data["toolCallId"]),
          ...identityField("tool_name", data["toolName"]),
          ...(data["isError"] === true
            ? { is_error: true as const }
            : undefined),
        }
      : undefined),
  };
  if (options.omitPayload) return fields;

  const text = conversationEventText(data, { writtenOnly: true }) ?? "";
  const toolCalls = conversationEventToolCalls(data);
  // An offset is valid only when this text is the text that
  // readConversationEvent reads.
  const readText = (offset: number) =>
    readConversationEventCall(event.seq, options.otherConversationId, {
      ...(text === fullText ? { offset } : undefined),
    });
  const readCall = () =>
    readConversationEventCall(event.seq, options.otherConversationId);
  return {
    ...fields,
    ...(text
      ? { text: cutText(text, MAX_EVENT_TEXT_CHARS, readText) }
      : undefined),
    ...(toolCalls.length > 0
      ? {
          tool_calls: toolCalls.map((call) => ({
            ...call,
            arguments: cutArguments(call.arguments, readCall),
          })),
        }
      : undefined),
  };
}

function identityField(key: "tool_call_id" | "tool_name", value: unknown) {
  return typeof value === "string" && value
    ? { [key]: value.slice(0, MAX_IDENTITY_CHARS) }
    : undefined;
}

/** The readConversationEvent call that reads the rest of a cut event. */
function readConversationEventCall(
  seq: number,
  conversationId: string | undefined,
  extra: { offset?: number } = {},
): string {
  return `readConversationEvent(${JSON.stringify({
    ...(conversationId ? { conversation_id: conversationId } : undefined),
    seq,
    ...extra,
  })})`;
}

/** Cut text at `max` chars and end it with how much is left and where. */
function cutText(
  text: string,
  max: number,
  readRest: (offset: number) => string,
): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}…[+${(text.length - max).toLocaleString("en-US")} chars: ${readRest(max)}]`;
}

/** Cut every long string in JSON arguments, keeping their shape. */
function cutArguments(
  args: Record<string, unknown>,
  readCall: () => string,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(args).map(([key, value]) => [
      key,
      cutValue(value, readCall),
    ]),
  );
}

function cutValue(value: unknown, readCall: () => string): unknown {
  if (typeof value === "string") {
    return cutText(value, MAX_ARGUMENT_STRING_CHARS, readCall);
  }
  if (Array.isArray(value)) {
    return value.map((item: unknown) => cutValue(item, readCall));
  }
  if (value && typeof value === "object") {
    return cutArguments(Object.fromEntries(Object.entries(value)), readCall);
  }
  return value;
}

function boundEventData(
  data: ConversationEvent["data"] | Record<string, unknown>,
  options: { omitPayload?: boolean },
) {
  const payloadJsonBytes = jsonByteLength(data);
  if (!options.omitPayload && payloadJsonBytes <= MAX_EVENT_DATA_BYTES) {
    return data;
  }

  return {
    ...eventIdentity(data),
    payload_omitted: true,
    payload_json_bytes: payloadJsonBytes,
  };
}

function jsonByteLength(value: unknown): number {
  return textEncoder.encode(JSON.stringify(value)).byteLength;
}

function eventIdentity(data: Record<string, unknown>) {
  const identityKeys = [
    "type",
    "originalType",
    "messageId",
    "role",
    "turnId",
    "toolCallId",
    "toolName",
    "subagentInvocationId",
    "subagentKind",
    "childConversationId",
    "outcome",
    "failureCode",
    "provider",
    "kind",
    "modelId",
  ] as const;

  return Object.fromEntries(
    identityKeys.flatMap((key) => {
      const value = data[key];
      return typeof value === "string"
        ? [[key, value.slice(0, MAX_IDENTITY_CHARS)]]
        : [];
    }),
  );
}
