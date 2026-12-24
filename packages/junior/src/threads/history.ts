import {
  storedMessageMetaReadSchema,
  storedMessageMetaSchema,
} from "./message-meta";
import * as z from "zod";
import {
  agentHistoryItemSchema,
  historyBaseDataSchema,
} from "@/core/history/items";
import {
  storedReplacementDataSchema,
  type CompactionReplacement,
} from "@/threads/compaction-event";
import {
  decodeAgentHistoryPayload,
  isAgentHistoryType,
} from "@/core/history/rows";

export type HistoryReplacementResult =
  | { status: "replaced"; historyVersion: number; seq: number }
  | { status: "conflict"; historyVersion: number };

const mcpProviderConnectedEventDataSchema = z
  .object({
    type: z.literal("mcp_provider_connected"),
    provider: z.string().min(1),
    credentialSubjectId: z.string().min(1),
  })
  .strict();

const skillLoadedEventDataSchema = z
  .object({
    type: z.literal("skill_loaded"),
    skillName: z.string().min(1),
  })
  .strict();

const unownedMcpProviderConnectedEventDataSchema = z
  .object({
    type: z.literal("mcp_provider_connected_unowned"),
    provider: z.string().min(1),
  })
  .strict();

export const authorizationKindSchema = z.union([
  z.literal("plugin"),
  z.literal("mcp"),
]);

export type AuthorizationKind = z.output<typeof authorizationKindSchema>;

const authorizationRequestedEventDataSchema = z
  .object({
    type: z.literal("authorization_requested"),
    kind: authorizationKindSchema,
    provider: z.string().min(1),
    actorId: z.string().min(1),
    authorizationId: z.string().min(1),
    delivery: z.union([
      z.literal("private_link_sent"),
      z.literal("private_link_reused"),
    ]),
    turnId: z.string().min(1).optional(),
    scope: z.string().min(1).optional(),
    expiresAtMs: z.number().int().nonnegative().optional(),
    authSessionId: z.string().min(1).optional(),
  })
  .strict();

const authorizationCompletedEventDataSchema = z
  .object({
    type: z.literal("authorization_completed"),
    kind: authorizationKindSchema,
    provider: z.string().min(1),
    actorId: z.string().min(1),
    authorizationId: z.string().min(1),
  })
  .strict();

const toolExecutionStartedEventDataSchema = z
  .object({
    type: z.literal("tool_execution_started"),
    toolCallId: z.string().min(1),
    toolName: z.string().min(1),
  })
  .strict();

const guardianActionReviewedEventDataSchema = z
  .object({
    type: z.literal("guardian_action_reviewed"),
    turnId: z.string().min(1),
    toolCallId: z.string().min(1),
    toolName: z.string().min(1),
    costUsd: z.number().finite().nonnegative().optional(),
    decision: z.enum(["allow", "ask", "deny"]),
    rule: z.string().min(1).optional(),
    reason: z.string().min(1).optional(),
    riskLevel: z.enum(["low", "medium", "high", "critical"]).optional(),
    userAuthorization: z.enum(["high", "medium", "low", "unknown"]).optional(),
  })
  .strict();

const threadMessageRoleSchema = z.union([
  z.literal("user"),
  z.literal("assistant"),
  z.literal("system"),
]);

export const threadNoticeKindSchema = z.enum(["failure", "sign_in"]);

export type ThreadNoticeKind = z.output<typeof threadNoticeKindSchema>;

const messageEventDataSchema = z
  .object({
    type: z.literal("message"),
    messageId: z.string().min(1),
    role: threadMessageRoleSchema,
    text: z.string(),
    authorIdentityId: z.string().min(1).optional(),
    sourceSeq: z.number().int().nonnegative().optional(),
    noticeKind: threadNoticeKindSchema.optional(),
    meta: storedMessageMetaSchema.optional(),
  })
  .strict();

const messageUpdatedEventDataSchema = messageEventDataSchema.extend({
  type: z.literal("message_updated"),
});

const messageHandledEventDataSchema = z
  .object({
    type: z.literal("message_handled"),
    messageId: z.string().min(1),
  })
  .strict();

const messagesSummarizedEventDataSchema = z
  .object({
    type: z.literal("messages_summarized"),
    historyFromSeq: z.number().int().nonnegative(),
    compactions: z
      .array(
        z
          .object({
            coveredMessageCount: z.number().int().nonnegative(),
            createdAtMs: z.number(),
            id: z.string().min(1),
            summary: z.string(),
          })
          .strict(),
      )
      .optional(),
  })
  .strict();

export const threadTurnSurfaceSchema = z.enum([
  "slack",
  "api",
  "scheduler",
  "internal",
]);

export const threadTurnFailureCodeSchema = z.enum([
  "agent_run_failed",
  "delivery_failed",
  "model_execution_failed",
  "persistence_failed",
]);

export type ThreadTurnFailureCode = z.output<
  typeof threadTurnFailureCodeSchema
>;

const storedTurnFailureCodeSchema = z.union([
  z.enum(["step_failed", "attempts_exhausted", "model_failed"]),
  threadTurnFailureCodeSchema,
]);

export type StoredTurnFailureCode = z.output<
  typeof storedTurnFailureCodeSchema
>;

export const threadTurnFailureReasonSchema = z.enum([
  "auth",
  "permission",
  "rate_limit",
  "capacity",
  "timeout",
  "network",
  "server",
  "invalid_request",
  "invalid_response",
  "quota",
  "content_policy",
  "unknown",
  "empty_output",
  "tool_errors",
  "suppressed_output",
  "cut_off_output",
  "execution_limit",
  "action_review_unavailable",
]);

export type ThreadTurnFailureReason = z.output<
  typeof threadTurnFailureReasonSchema
>;

const turnStartedEventDataSchema = z
  .object({
    type: z.literal("turn_started"),
    turnId: z.string().min(1),
    inputMessageIds: z.array(z.string().min(1)).min(1),
    surface: threadTurnSurfaceSchema.optional(),
    threadContextThroughSeq: z.number().int().nonnegative().optional(),
  })
  .strict()
  .refine(
    (data) =>
      new Set(data.inputMessageIds).size === data.inputMessageIds.length,
    "turn input message ids must be unique",
  );

const legacyTurnRoutedEventDataSchema = z
  .object({
    type: z.literal("turn_routed"),
    turnId: z.string().min(1),
    modelProfile: z.string().min(1),
    modelId: z.string().min(1),
    costUsd: z.number().finite().nonnegative().optional(),
    reasoningLevel: z.string().min(1),
    confidence: z.number().min(0).max(1).optional(),
    source: z.string().min(1),
  })
  .strict();

const turnContextEventDataSchema = z
  .object({
    type: z.literal("turn_context"),
    turnId: z.string().min(1),
    pluginName: z.string().min(1),
    kind: z.string().min(1).max(64),
    version: z.number().int().positive(),
    content: z.record(z.string(), z.unknown()),
  })
  .strict();

const structuredThreadEventDataSchema = z
  .object({
    type: z.literal("structured_event"),
    namespace: z.string().regex(/^[a-z][a-z0-9-]*$/),
    name: z.string().regex(/^[a-z][a-z0-9_]*$/),
    version: z.number().int().positive(),
    turnId: z.string().min(1).optional(),
    content: z.record(z.string(), z.unknown()),
  })
  .strict();

const deliveredAttachmentSchema = z
  .object({
    id: z.string().min(1),
    filename: z.string().min(1),
    contentType: z.string().min(1),
    bytes: z.number().int().nonnegative(),
  })
  .strict();

const attachmentsDeliveredEventDataSchema = z
  .object({
    type: z.literal("attachments_delivered"),
    attachments: z.array(deliveredAttachmentSchema).min(1),
    toolCallId: z.string().min(1).optional(),
    turnId: z.string().min(1).optional(),
  })
  .strict();

const replyPostedEventDataSchema = z
  .object({
    type: z.literal("reply_posted"),
    plugin: z.string().min(1),
    text: z.string().min(1),
    url: z.string().url().optional(),
    toolCallId: z.string().min(1),
  })
  .strict();

const reactionAddedEventDataSchema = z
  .object({
    type: z.literal("reaction_added"),
    messageId: z.string().min(1),
    emoji: z.string().min(1),
  })
  .strict();

const turnCompletedEventDataSchema = z
  .object({
    type: z.literal("turn_completed"),
    turnId: z.string().min(1),
    outcome: z.enum(["success", "no_reply", "cancelled", "blocked"]),
  })
  .strict();

const turnFailedEventDataSchema = z
  .object({
    type: z.literal("turn_failed"),
    turnId: z.string().min(1),
    failureCode: storedTurnFailureCodeSchema,
    failureReason: z.string().min(1).optional(),
    eventId: z
      .string()
      .regex(/^[a-f0-9]{32}$/i)
      .optional(),
  })
  .strict();

const subagentStartedEventDataSchema = z
  .object({
    type: z.literal("subagent_started"),
    subagentInvocationId: z.string().min(1),
    subagentKind: z.string().min(1),
    agentName: z.string().min(1).optional(),
    task: z.string().min(1).optional(),
    title: z.string().min(1).optional(),
    modelId: z.string().min(1).optional(),
    parentToolCallId: z.string().min(1).optional(),
    reasoningLevel: z.string().min(1).optional(),
    childThreadId: z.string().min(1),
  })
  .strict();

const subagentEndedEventDataSchema = z
  .object({
    type: z.literal("subagent_ended"),
    subagentInvocationId: z.string().min(1),
    outcome: z.union([
      z.literal("success"),
      z.literal("blocked"),
      z.literal("error"),
      z.literal("aborted"),
    ]),
    errorCode: z.string().min(1).optional(),
  })
  .strict();

const legacyModelProfileSchema = z.string().min(1).optional();

const compactionRequestedEventDataSchema = z
  .object({
    type: z.literal("compaction_requested"),
    markSeq: z.number().int().nonnegative(),
    historyVersion: z.number().int().nonnegative(),
    modelProfile: legacyModelProfileSchema,
    modelId: z.string().min(1),
  })
  .strict();

const compactionPreparedFields = compactionRequestedEventDataSchema.extend({
  type: z.literal("compaction_prepared"),
  costUsd: z.number().finite().nonnegative().optional(),
});

const compactionPreparedEventDataSchema = z.discriminatedUnion("outcome", [
  compactionPreparedFields.extend({
    outcome: z.literal("ready"),
    summary: z.string().min(1),
    coveredSeq: z.number().int().nonnegative().optional(),
  }),
  compactionPreparedFields.extend({
    outcome: z.literal("failed"),
    errorType: z.string().min(1).max(64),
  }),
]);

const appendableThreadEventDataSchema = z.union([
  messageEventDataSchema,
  messageUpdatedEventDataSchema,
  agentHistoryItemSchema,
  mcpProviderConnectedEventDataSchema,
  skillLoadedEventDataSchema,
  authorizationRequestedEventDataSchema,
  authorizationCompletedEventDataSchema,
  toolExecutionStartedEventDataSchema,
  guardianActionReviewedEventDataSchema,
  messageHandledEventDataSchema,
  messagesSummarizedEventDataSchema,
  turnStartedEventDataSchema,
  turnContextEventDataSchema,
  structuredThreadEventDataSchema,
  attachmentsDeliveredEventDataSchema,
  replyPostedEventDataSchema,
  reactionAddedEventDataSchema,
  turnCompletedEventDataSchema,
  turnFailedEventDataSchema,
  subagentStartedEventDataSchema,
  subagentEndedEventDataSchema,
  compactionRequestedEventDataSchema,
  compactionPreparedEventDataSchema,
]);

export const threadEventDataSchema = z.union([
  appendableThreadEventDataSchema,
  storedReplacementDataSchema,
  historyBaseDataSchema,
  legacyTurnRoutedEventDataSchema,
  unownedMcpProviderConnectedEventDataSchema,
]);

export type ThreadEventData = z.output<typeof threadEventDataSchema>;

export const KNOWN_THREAD_EVENT_TYPES = [
  "message",
  "message_updated",
  "user_message",
  "assistant_message",
  "tool_result",
  "system_message",
  "mcp_provider_connected",
  "mcp_provider_connected_unowned",
  "skill_loaded",
  "authorization_requested",
  "authorization_completed",
  "tool_execution_started",
  "guardian_action_reviewed",
  "message_handled",
  "messages_summarized",
  "turn_started",
  "turn_context",
  "structured_event",
  "attachments_delivered",
  "reply_posted",
  "reaction_added",
  "turn_routed",
  "turn_completed",
  "turn_failed",
  "subagent_started",
  "subagent_ended",
  "handoff",
  "compaction",
  "compaction_requested",
  "compaction_prepared",
  "history_base",
] as const;

export type KnownThreadEventType = (typeof KNOWN_THREAD_EVENT_TYPES)[number];

const knownThreadEventTypeSchema = z.enum(KNOWN_THREAD_EVENT_TYPES);

const unknownThreadEventDataSchema = z
  .object({
    type: z.literal("unknown"),
    originalType: z.string().min(1),
    payload: z.unknown(),
  })
  .strict();

const threadEventEnvelopeSchema = z
  .object({
    schemaVersion: z.number().int().nonnegative(),
    seq: z.number().int().nonnegative(),
    historyVersion: z.number().int().nonnegative(),
    idempotencyKey: z.string().min(1).optional(),
    turnId: z.string().min(1).optional(),
    createdAtMs: z.number().finite(),
  })
  .strict();

export const threadEventSchema = z.union([
  threadEventEnvelopeSchema
    .extend({
      schemaVersion: z.union([z.literal(1), z.literal(2)]),
      data: threadEventDataSchema,
    })
    .refine(
      (event) =>
        event.schemaVersion === 1 || isAgentHistoryType(event.data.type),
    ),
  threadEventEnvelopeSchema.extend({
    data: unknownThreadEventDataSchema,
  }),
]);

export type ThreadEvent = z.output<typeof threadEventSchema>;

export type MessagesSummarizedEvent = Omit<
  Extract<ThreadEvent, { schemaVersion: 1 | 2 }>,
  "data"
> & {
  data: Extract<ThreadEventData, { type: "messages_summarized" }>;
};

export interface MessageHistory {
  events: ThreadEvent[];
  historyFromSeq: number;
}

const storedThreadEventSchema = threadEventEnvelopeSchema.extend({
  type: z.string().min(1),
  payload: z.unknown(),
});

function eventDataObjects(schema: z.core.$ZodType): z.ZodObject[] {
  if (schema instanceof z.ZodUnion) {
    return schema.options.flatMap(eventDataObjects);
  }
  if (schema instanceof z.ZodObject) return [schema];
  throw new Error("Thread event data schemas must be objects");
}

function storedEventDataSchema(schema: z.ZodObject): z.ZodObject {
  if (
    schema === messageEventDataSchema ||
    schema === messageUpdatedEventDataSchema
  ) {
    return schema.extend({ meta: storedMessageMetaReadSchema }).strip();
  }
  return schema.def.catchall instanceof z.ZodNever ? schema.strip() : schema;
}

const [firstStoredEventData, ...restStoredEventData] = eventDataObjects(
  threadEventDataSchema,
).map(storedEventDataSchema);

const storedThreadEventDataSchema = z.union([
  firstStoredEventData!,
  ...restStoredEventData,
]);

function decodeStoredEventData(type: string, payload: unknown): unknown {
  const data =
    typeof payload === "object" && payload !== null && !Array.isArray(payload)
      ? { ...payload, type }
      : { type };
  return storedThreadEventDataSchema.parse(data);
}

export function decodeStoredThreadEvent(
  value: z.input<typeof storedThreadEventSchema>,
): ThreadEvent {
  const stored = storedThreadEventSchema.parse(value);
  const { type, payload, ...envelope } = stored;
  const knownType = knownThreadEventTypeSchema.safeParse(type).success;
  if (stored.schemaVersion === 2 && isAgentHistoryType(type)) {
    return threadEventSchema.parse({
      ...envelope,
      data: { ...decodeAgentHistoryPayload(type, payload), type },
    });
  }
  if (stored.schemaVersion === 1 && knownType) {
    return threadEventSchema.parse({
      ...envelope,
      data: decodeStoredEventData(type, payload),
    });
  }
  return threadEventSchema.parse({
    ...envelope,
    data: { type: "unknown", originalType: type, payload },
  });
}

export const newThreadEventSchema = z
  .object({
    data: appendableThreadEventDataSchema,
    idempotencyKey: z.string().min(1).optional(),
    turnId: z.string().min(1).optional(),
    createdAtMs: z.number().finite(),
  })
  .strict();

export type NewThreadEvent = z.output<typeof newThreadEventSchema>;

export const MAX_THREAD_EVENT_SEQ = 2_147_483_647;

export interface ThreadEventQuery {
  afterSeq?: number;
  beforeSeq?: number | undefined;
  limit: number;
  types?: readonly KnownThreadEventType[];
}

export interface ThreadEventPage {
  events: ThreadEvent[];
  hasOlder: boolean;
  hasNewer: boolean;
}

export interface ThreadEventStore {
  append(
    threadId: string,
    events: NewThreadEvent[],
    options?: {
      activity?: "preserve";
    },
  ): Promise<Array<Pick<ThreadEvent, "seq" | "historyVersion">>>;
  replaceHistory(
    threadId: string,
    replacement: CompactionReplacement,
    options?: { expectedHistoryVersion?: number },
  ): Promise<HistoryReplacementResult>;
  loadByIdempotencyKey(
    threadId: string,
    idempotencyKey: string,
  ): Promise<ThreadEvent | undefined>;
  loadLatestStructuredEvent(
    threadId: string,
    namespace: string,
    name: string,
  ): Promise<ThreadEvent | undefined>;
  loadLatestInstruction(threadId: string): Promise<ThreadEvent | undefined>;
  loadCurrentHistoryVersion(threadId: string): Promise<number>;
  loadCurrentHistory(threadId: string): Promise<ThreadEvent[]>;
  loadEventsAfter(threadId: string, afterSeq: number): Promise<ThreadEvent[]>;
  loadHistoryContaining(
    threadId: string,
    seq: number,
    throughSeq?: number,
  ): Promise<ThreadEvent[] | undefined>;
  loadMessageHistory(threadId: string): Promise<MessageHistory>;
  loadHistory(threadId: string): Promise<ThreadEvent[]>;
  loadEventsOfType(
    threadId: string,
    type: KnownThreadEventType,
  ): Promise<ThreadEvent[]>;
  loadLatestEventOfTypes(
    threadId: string,
    types: readonly KnownThreadEventType[],
  ): Promise<ThreadEvent | undefined>;
  loadCurrentEventsOfTypes(
    threadId: string,
    types: readonly KnownThreadEventType[],
  ): Promise<ThreadEvent[]>;
  query(threadId: string, query: ThreadEventQuery): Promise<ThreadEventPage>;
}
