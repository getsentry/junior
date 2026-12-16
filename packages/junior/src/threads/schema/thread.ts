import { artifactCommentsSchema } from "@/artifacts/comments";
import { messageAttachmentSchema } from "@/chat/attachments/input";
import { messageCardRefSchema } from "@/threads/cards";
import { inboxItemChangeRecordSchema } from "@/inbox/change-record";
import * as z from "zod";
import { threadReadPositionSchema } from "./read-position";
import { threadKindSchema } from "./kind";
import { threadReportStatusSchema } from "./status";
import { spaceRefSchema } from "@/spaces/schema/space";
import { objectTypeSchema } from "@sentry/junior-plugin-api";
import {
  threadTurnFailureCodeSchema,
  threadTurnFailureReasonSchema,
} from "@/threads/history";
import { agentTypeSchema } from "@/chat/child-agents/agent-types";
import { isAgentMessageEventType } from "@/chat/child-agents/result-event-type";
import { usageCostSchema, usageSchema } from "@/usage-schema";
import { threadChildAgentTotalsSchema } from "@/api/schema/child-agent-totals";
import {
  threadSidebarAnnotationSchema,
  liveAnnotationSchema,
  threadEventPresentationSchema,
} from "@sentry/junior-plugin-api";
import { objectPreviewImageSchema } from "@/api/schema/object-preview-image";
import { ACTIVITY_PREVIEW_MAX_LENGTH } from "@/api/schema/activity-preview-text";

export { threadTurnFailureCodeSchema, threadTurnFailureReasonSchema };

export const threadSurfaceSchema = z.enum([
  "api",
  "internal",
  "scheduler",
  "slack",
]);

export const threadCostSchema = usageCostSchema;

export const threadUsageSchema = usageSchema;

export const threadParamsSchema = z
  .object({
    threadId: z.string().min(1),
  })
  .strict();

export const threadAttachmentParamsSchema = z
  .object({
    attachmentId: z.string().min(1),
    threadId: z.string().min(1),
  })
  .strict();

export const threadAttachmentQuerySchema = z
  .object({
    download: z.stringbool().optional(),
  })
  .strict();

export const THREAD_EVENT_PAGE_LIMIT = 150;

export const threadDetailQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(1_000).optional(),
    unreadPage: z.stringbool().optional(),
    mailbox: z.stringbool().optional(),
    after: z.string().min(1).optional(),
  })
  .strict();

const threadEventsLimitSchema = z.coerce
  .number()
  .int()
  .min(1)
  .max(1_000)
  .default(THREAD_EVENT_PAGE_LIMIT);

export const threadEventsQuerySchema = z.union([
  z
    .object({ before: z.string().min(1), limit: threadEventsLimitSchema })
    .strict(),
  z
    .object({ after: z.string().min(1), limit: threadEventsLimitSchema })
    .strict(),
  z
    .object({ around: z.string().min(1), limit: threadEventsLimitSchema })
    .strict(),
  z
    .object({
      event: z.coerce.number().int().min(0),
      limit: threadEventsLimitSchema,
    })
    .strict(),
  z
    .object({ turn: z.string().min(1), limit: threadEventsLimitSchema })
    .strict(),
  z
    .object({
      message: z.string().min(1),
      limit: threadEventsLimitSchema,
    })
    .strict(),
]);

export const actorIdentitySchema = z
  .object({
    avatarUrl: z.string().optional(),
    email: z.string().optional(),
    fullName: z.string().optional(),
    slackUserId: z.string().optional(),
    slackUserName: z.string().optional(),
  })
  .strict();

export const threadAuxiliaryCostsSchema = z
  .object({
    costUsd: z.number().finite().nonnegative(),
    operations: z
      .array(
        z
          .object({
            costUsd: z.number().finite().nonnegative(),
            events: z.number().int().positive(),
            name: z.string().min(1),
            namespace: z.string().min(1),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();

export const threadSourceTaskSchema = z
  .object({
    id: z.string().min(1).optional(),
    kind: z.enum(["scheduled", "event"]),
    label: z.string().min(1).optional(),
    title: z.string().min(1).optional(),
    triggerMessageId: z.string().min(1).optional(),
    triggerLabel: z.string().min(1).optional(),
    credentialMode: z.enum(["creator", "system"]).optional(),
    credentialUser: z.string().min(1).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (Boolean(value.id) !== Boolean(value.label)) {
      context.addIssue({
        code: "custom",
        message: "sourceTask id and label must both be set or both omitted",
      });
    }
  });

const threadAnnotationReportSchema = liveAnnotationSchema.and(
  z.object({
    previewImages: z.array(objectPreviewImageSchema).optional(),
  }),
);

export const threadActivityPreviewSchema = z
  .object({
    createdAt: z.string().datetime(),
    mentions: z.array(actorIdentitySchema).optional(),
    role: z.enum(["assistant", "user"]),
    text: z.string().min(1).max(ACTIVITY_PREVIEW_MAX_LENGTH),
  })
  .strict();

export const threadSummaryReportSchema = z
  .object({
    displayTitle: z.string(),
    summary: z.string().optional(),
    activityPreview: threadActivityPreviewSchema.optional(),
    cumulativeDurationMs: z.number(),
    cumulativeUsage: threadUsageSchema.optional(),
    auxiliaryCosts: threadAuxiliaryCostsSchema.optional(),
    childAgentTotals: threadChildAgentTotalsSchema.optional(),
    threadId: z.string(),
    kind: threadKindSchema,
    parentThreadId: z.string().min(1).optional(),
    isParticipant: z.boolean(),
    visibility: z.enum(["private", "public"]).optional(),
    space: spaceRefSchema.nullable().optional(),
    status: threadReportStatusSchema,
    treeState: threadReportStatusSchema.optional(),
    watching: z.boolean().optional(),
    turnActive: z.boolean(),
    startedAt: z.string(),
    lastSeenAt: z.string(),
    lastProgressAt: z.string(),
    lastMessageAt: z.string().datetime().optional(),
    surface: threadSurfaceSchema,
    actorIdentity: actorIdentitySchema.optional(),
    participants: z.array(actorIdentitySchema).optional(),
    archivedAt: z.string().datetime().nullable().optional(),
    pinnedAt: z.string().datetime().nullable().optional(),
    pinPosition: z.number().int().optional(),
    channel: z.string().optional(),
    channelName: z.string().optional(),
    channelNameRedacted: z.boolean().optional(),
    locationId: z.string().optional(),
    canContinueInSlack: z.literal(true).optional(),
    leaveEndsAccess: z.literal(true).optional(),
    joined: z.boolean().optional(),
    deliveryPaused: z.boolean().optional(),
    sentryTraceUrl: z.string().optional(),
    locationUrl: z.string().url().optional(),
    traceId: z.string().optional(),
    sidebarAnnotations: z.array(threadSidebarAnnotationSchema).optional(),
    assignedWork: z.boolean().optional(),
    finishedWorkAt: z.string().datetime().optional(),
    isPriority: z.boolean().optional(),
    unfinishedWork: z.boolean().optional(),
  })
  .strict();

export function isEventMessage(message: {
  role: string;
  eventType?: string | undefined;
  reviewItemChanges?: readonly unknown[] | undefined;
}): message is typeof message & { eventType: string } {
  return (
    message.role === "user" &&
    message.eventType !== undefined &&
    !isAgentMessageEventType(message.eventType) &&
    !message.reviewItemChanges?.length
  );
}

export const threadReportMessageEventSchema = z
  .object({
    eventType: z.string().min(1),
    label: z.string().min(1).optional(),
    objectType: objectTypeSchema.optional(),
    trustedSummary: z.string().min(1).optional(),
  })
  .strict();

const threadReportMessageEventDataSchema = z
  .object({
    type: z.literal("message"),
    messageId: z.string().min(1),
    role: z.enum(["assistant", "system", "user"]),
    source: z.enum(["slack", "web"]).optional(),
    actorIdentity: actorIdentitySchema.optional(),
    actorIdentityId: z.string().min(1).optional(),
    fromParentAgent: z.literal(true).optional(),
    eventType: z.string().min(1).optional(),
    eventNamespace: z.string().min(1).optional(),
    eventIdentifier: z.string().min(1).optional(),
    eventObjectType: objectTypeSchema.optional(),
    eventStatus: z.string().min(1).optional(),
    eventWatchId: z.string().min(1).optional(),
    explicitMention: z.boolean().optional(),
    quiet: z.literal(true).optional(),
    trustedSummary: z.string().min(1).optional(),
    events: z.array(threadReportMessageEventSchema).optional(),
    cards: z.array(messageCardRefSchema).optional(),
    reviewItemChanges: z.array(inboxItemChangeRecordSchema).min(1).optional(),
    artifactComments: artifactCommentsSchema.optional(),
    text: z.string().optional(),
    attachments: z.array(messageAttachmentSchema).optional(),
    redacted: z.literal(true).optional(),
  })
  .strict()
  .superRefine((data, context) => {
    if ((data.text === undefined) === (data.redacted !== true)) {
      context.addIssue({
        code: "custom",
        message: "message content must be text or explicitly redacted",
      });
    }
    if (
      data.redacted &&
      (data.actorIdentity ||
        data.artifactComments ||
        data.cards ||
        data.attachments ||
        data.events ||
        data.reviewItemChanges)
    ) {
      context.addIssue({
        code: "custom",
        message:
          "redacted messages must not expose actor identity, comments, cards, attachments, events, or inbox item changes",
      });
    }
  });

const threadReportMessageHandledEventDataSchema = z
  .object({
    type: z.literal("message_handled"),
    messageId: z.string().min(1),
  })
  .strict();

const threadReportToolCallSchema = z
  .object({
    toolCallId: z.string().min(1),
    name: z.string().min(1),
    status: z.enum(["running", "completed", "error"]),
    startedAt: z.string().datetime().optional(),
    startedSeq: z.number().int().nonnegative().optional(),
    input: z.unknown().optional(),
    output: z.unknown().optional(),
  })
  .strict()
  .superRefine((call, context) => {
    if ((call.startedAt === undefined) !== (call.startedSeq === undefined)) {
      context.addIssue({
        code: "custom",
        message: "tool start sequence and timestamp must be provided together",
      });
    }
  });

const threadReportReasoningPartSchema = z
  .object({
    type: z.literal("reasoning"),
    text: z.string().min(1).optional(),
    redacted: z.literal(true).optional(),
  })
  .strict()
  .superRefine((data, context) => {
    if ((data.text === undefined) === (data.redacted !== true)) {
      context.addIssue({
        code: "custom",
        message: "reasoning content must be text or explicitly redacted",
      });
    }
  });

const threadReportAssistantToolCallPartSchema = z
  .object({
    type: z.literal("tool_call"),
    toolCallId: z.string().min(1),
  })
  .strict();

const threadReportAssistantMetadataSchema = z
  .object({
    parts: z
      .array(
        z.discriminatedUnion("type", [
          threadReportReasoningPartSchema,
          threadReportAssistantToolCallPartSchema,
        ]),
      )
      .min(1),
  })
  .strict();

const threadReportToolCallsEventDataSchema = z
  .object({
    type: z.literal("tool_calls"),
    calls: z.array(threadReportToolCallSchema).min(1),
    assistant: threadReportAssistantMetadataSchema.optional(),
  })
  .strict()
  .superRefine((data, context) => {
    if (!data.assistant) return;
    const callCounts = new Map<string, number>();
    for (const call of data.calls) {
      callCounts.set(
        call.toolCallId,
        (callCounts.get(call.toolCallId) ?? 0) + 1,
      );
    }
    const partCounts = new Map<string, number>();
    for (const part of data.assistant.parts) {
      if (part.type !== "tool_call") continue;
      partCounts.set(
        part.toolCallId,
        (partCounts.get(part.toolCallId) ?? 0) + 1,
      );
    }
    if (
      callCounts.size !== partCounts.size ||
      [...callCounts].some(
        ([toolCallId, count]) => partCounts.get(toolCallId) !== count,
      )
    ) {
      context.addIssue({
        code: "custom",
        path: ["assistant", "parts"],
        message: "assistant tool parts must reference every call exactly once",
      });
    }
  });

const threadReportAssistantMessageEventDataSchema = z
  .object({
    type: z.literal("assistant_message"),
    parts: z.array(threadReportReasoningPartSchema),
  })
  .strict();

const threadReportTurnLifecycleEventDataSchema = z.discriminatedUnion("state", [
  z
    .object({
      type: z.literal("turn_lifecycle"),
      turnId: z.string().min(1),
      state: z.enum(["succeeded", "no_reply", "blocked"]),
    })
    .strict(),
  z
    .object({
      type: z.literal("turn_lifecycle"),
      turnId: z.string().min(1),
      state: z.literal("started"),
      inputMessageIds: z.array(z.string().min(1)).min(1).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("turn_lifecycle"),
      turnId: z.string().min(1),
      state: z.literal("failed"),
      failureCode: threadTurnFailureCodeSchema,
      failureReason: threadTurnFailureReasonSchema.optional(),
      eventId: z
        .string()
        .regex(/^[a-f0-9]{32}$/i)
        .optional(),
      sentryEventUrl: z.string().url().optional(),
    })
    .strict(),
]);

const threadReportGuardianActionReviewedEventDataSchema = z
  .object({
    type: z.literal("guardian_action_reviewed"),
    turnId: z.string().min(1),
    toolCallId: z.string().min(1),
    toolName: z.string().min(1),
    decision: z.enum(["allow", "ask", "deny"]),
    rule: z.string().min(1).optional(),
    reason: z.string().min(1).optional(),
    riskLevel: z.enum(["low", "medium", "high", "critical"]).optional(),
    userAuthorization: z.enum(["high", "medium", "low", "unknown"]).optional(),
  })
  .strict();

const threadReportTurnContextEventDataSchema = z
  .object({
    type: z.literal("turn_context"),
    turnId: z.string().min(1),
    pluginName: z.string().min(1),
    kind: z.string().min(1),
    version: z.number().int().positive(),
    content: z.record(z.string(), z.unknown()),
  })
  .strict();

const threadReportStructuredEventDataSchema = z
  .object({
    type: z.literal("structured_event"),
    namespace: z.string().min(1),
    name: z.string().min(1),
    version: z.number().int().positive(),
    turnId: z.string().min(1).optional(),
    presentation: threadEventPresentationSchema,
  })
  .strict();

const threadReportAttachmentsDeliveredEventDataSchema = z
  .object({
    type: z.literal("attachments_delivered"),
    attachments: z.array(messageAttachmentSchema).min(1),
  })
  .strict();

const threadReportReplyPostedEventDataSchema = z
  .object({
    type: z.literal("reply_posted"),
    plugin: z.string().min(1),
    text: z.string().min(1),
    url: z.string().url().optional(),
  })
  .strict();

const threadReportReactionAddedEventDataSchema = z
  .object({
    type: z.literal("reaction_added"),
    messageId: z.string().min(1),
    emoji: z.string().min(1),
  })
  .strict();

const threadReportCompactionEventDataSchema = z
  .object({
    type: z.literal("compaction"),
    modelId: z.string().min(1).optional(),
    summary: z.string().min(1).optional(),
    details: z
      .object({
        reason: z.literal("capacity"),
        estimatedInputTokens: z.number().int().nonnegative(),
        replacementInputTokens: z.number().int().nonnegative().optional(),
        triggerTokens: z.number().int().nonnegative(),
        inputLimitTokens: z.number().int().positive(),
        inputMessageCount: z.number().int().nonnegative(),
        retainedMessageCount: z.number().int().nonnegative(),
        summaryChars: z.number().int().nonnegative(),
      })
      .strict()
      .optional(),
  })
  .strict();

const threadReportSubagentEventDataSchema = z
  .object({
    type: z.literal("subagent"),
    startedSeq: z.number().int().nonnegative(),
    startedAt: z.string().datetime(),
    childThreadId: z.string().min(1),
    childKind: z.enum(["thread", "task"]),
    subagentKind: z.string().min(1),
    agentName: z.string().min(1).optional(),
    task: z.string().min(1).optional(),
    title: z.string().min(1).optional(),
    parentToolCallId: z.string().min(1).optional(),
    status: z.enum(["running", "completed", "blocked", "error", "aborted"]),
  })
  .strict();

export const threadReportEventDataSchema = z.discriminatedUnion("type", [
  threadReportMessageEventDataSchema,
  threadReportMessageHandledEventDataSchema,
  threadReportAssistantMessageEventDataSchema,
  threadReportToolCallsEventDataSchema,
  threadReportTurnLifecycleEventDataSchema,
  threadReportTurnContextEventDataSchema,
  threadReportStructuredEventDataSchema,
  threadReportAttachmentsDeliveredEventDataSchema,
  threadReportReplyPostedEventDataSchema,
  threadReportReactionAddedEventDataSchema,
  threadReportGuardianActionReviewedEventDataSchema,
  threadReportCompactionEventDataSchema,
  threadReportSubagentEventDataSchema,
]);

export const agentMessagePeerSchema = z
  .object({
    threadId: z.string().min(1),
    title: z.string().min(1),
    actor: actorIdentitySchema.optional(),
  })
  .strict();

export const threadReportEventSchema = z
  .object({
    seq: z.number().int().nonnegative(),
    createdAt: z.string().datetime(),
    data: threadReportEventDataSchema,
    mentions: z.array(actorIdentitySchema).optional(),
    agentMessagePeers: z.array(agentMessagePeerSchema).optional(),
    model: z
      .object({
        modelId: z.string().min(1),
      })
      .strict()
      .optional(),
    modelCall: z
      .object({
        provider: z.string().min(1).optional(),
        api: z.string().min(1).optional(),
        stopReason: z.string().min(1).optional(),
        usage: threadUsageSchema.optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const threadEventHistorySchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("available") }).strict(),
  z
    .object({
      status: z.literal("redacted"),
      reason: z.literal("non_public_conversation"),
    })
    .strict(),
  z
    .object({
      status: z.literal("expired"),
      expiredAt: z.string().datetime(),
    })
    .strict(),
]);

export const threadModelUsageSchema = z
  .object({
    modelId: z.string(),
    usage: threadUsageSchema,
  })
  .strict();

function validateThreadEvents(
  report: {
    eventHistory: z.infer<typeof threadEventHistorySchema>;
    events: z.infer<typeof threadReportEventSchema>[];
  },
  context: z.RefinementCtx,
): void {
  if (report.eventHistory.status === "expired" && report.events.length > 0) {
    context.addIssue({
      code: "custom",
      path: ["events"],
      message: "expired event history must not contain events",
    });
  }
  for (let index = 1; index < report.events.length; index += 1) {
    if (report.events[index]!.seq <= report.events[index - 1]!.seq) {
      context.addIssue({
        code: "custom",
        path: ["events", index, "seq"],
        message: "report event sequences must be strictly increasing",
      });
    }
  }
  for (const [index, event] of report.events.entries()) {
    if (event.data.type === "message") {
      if (
        report.eventHistory.status === "redacted" &&
        event.data.redacted !== true
      ) {
        context.addIssue({
          code: "custom",
          path: ["events", index, "data"],
          message: "redacted event history must redact messages",
        });
      }
      if (
        report.eventHistory.status === "available" &&
        event.data.redacted === true
      ) {
        context.addIssue({
          code: "custom",
          path: ["events", index, "data"],
          message: "available event history must expose messages",
        });
      }
    }
    if (
      report.eventHistory.status === "redacted" &&
      event.data.type === "tool_calls" &&
      event.data.calls.some(
        (call) => call.input !== undefined || call.output !== undefined,
      )
    ) {
      context.addIssue({
        code: "custom",
        path: ["events", index, "data"],
        message: "redacted event history must redact tool payloads",
      });
    }
    if (
      report.eventHistory.status === "redacted" &&
      event.data.type === "assistant_message" &&
      event.data.parts.some((part) => part.text !== undefined)
    ) {
      context.addIssue({
        code: "custom",
        path: ["events", index, "data"],
        message: "redacted event history must redact assistant messages",
      });
    }
    if (
      report.eventHistory.status === "available" &&
      event.data.type === "assistant_message" &&
      event.data.parts.some((part) => part.redacted === true)
    ) {
      context.addIssue({
        code: "custom",
        path: ["events", index, "data"],
        message: "available event history must expose reasoning",
      });
    }
    if (
      event.data.type === "tool_calls" &&
      ((report.eventHistory.status === "redacted" &&
        event.data.assistant?.parts.some(
          (part) => part.type === "reasoning" && part.text !== undefined,
        )) ||
        (report.eventHistory.status === "available" &&
          event.data.assistant?.parts.some(
            (part) => part.type === "reasoning" && part.redacted === true,
          )))
    ) {
      context.addIssue({
        code: "custom",
        path: ["events", index, "data", "assistant"],
        message: "assistant reasoning must match event history visibility",
      });
    }
  }
}

export const threadAgentTreeNodeSchema = z
  .object({
    threadId: z.string().min(1),
    kind: threadKindSchema,
    label: z.string().min(1),
    agentType: agentTypeSchema.optional(),
    fork: z.literal(true).optional(),
  })
  .strict();

export type ThreadAgentTreeNode = z.infer<typeof threadAgentTreeNodeSchema>;

export const threadEventPageSchema = z
  .object({
    events: z.array(threadReportEventSchema),
    eventHistory: threadEventHistorySchema,
    previousCursor: z.string().min(1).optional(),
    nextCursor: z.string().min(1).optional(),
    generatedAt: z.string(),
  })
  .strict()
  .superRefine(validateThreadEvents);

export const THREAD_DETAIL_VERSION_HEADER = "x-junior-detail-version";

export const THREAD_VERSION_HEADER = "x-junior-conversation-version";

export const threadDetailReportSchema = threadSummaryReportSchema
  .extend({
    lead: z
      .object({
        reactions: z.record(z.string(), z.string().min(1)),
        statusLine: z.string().min(1).optional(),
      })
      .strict()
      .optional(),
    /**
     * The parent chain of a child Conversation, root first, with this
     * Conversation last. Root Conversations omit it.
     */
    agentTree: z.array(threadAgentTreeNodeSchema).min(2).optional(),
    annotations: z.array(threadAnnotationReportSchema).optional(),
    autoArchive: z.boolean().optional(),
    canAskQuickQuestion: z.boolean().optional(),
    canInvite: z.literal(true).optional(),
    readPosition: threadReadPositionSchema.optional(),
    unreadCursor: z.string().min(1).optional(),
    unreadPage: threadEventPageSchema.optional(),
    forkedFrom: z
      .object({
        threadId: z.string(),
        title: z.string().optional(),
      })
      .strict()
      .optional(),
    forks: z.array(z.string()).optional(),
    summaryMentions: z.array(actorIdentitySchema).optional(),
    modelUsage: z.array(threadModelUsageSchema).optional(),
    authors: z.record(z.string(), actorIdentitySchema).optional(),
    events: z.array(threadReportEventSchema),
    appended: z.literal(true).optional(),
    appendCursor: z.string().min(1).optional(),
    eventHistory: threadEventHistorySchema,
    previousCursor: z.string().min(1).optional(),
    generatedAt: z.string(),
    sentryConversationUrl: z.string().optional(),
    sourceTask: threadSourceTaskSchema.optional(),
  })
  .strict()
  .superRefine(validateThreadEvents);

export type ThreadTurnFailureCode = z.infer<typeof threadTurnFailureCodeSchema>;
export type ThreadTurnFailureReason = z.infer<
  typeof threadTurnFailureReasonSchema
>;
export type ThreadSurface = z.infer<typeof threadSurfaceSchema>;
export type ThreadCost = z.infer<typeof threadCostSchema>;
export type ThreadUsage = z.infer<typeof threadUsageSchema>;
export type ThreadAuxiliaryCosts = z.infer<typeof threadAuxiliaryCostsSchema>;
export type ActorIdentity = z.infer<typeof actorIdentitySchema>;
export type AgentMessagePeer = z.infer<typeof agentMessagePeerSchema>;
export type ThreadActivityPreview = z.infer<typeof threadActivityPreviewSchema>;
export type ThreadSummaryReport = z.infer<typeof threadSummaryReportSchema>;
export type ThreadModelUsage = z.infer<typeof threadModelUsageSchema>;
export type ThreadReportMessageEvent = z.infer<
  typeof threadReportMessageEventSchema
>;
export type ThreadReportEventData = z.infer<typeof threadReportEventDataSchema>;
export type ThreadReportEvent = z.infer<typeof threadReportEventSchema>;
export type ThreadEventHistory = z.infer<typeof threadEventHistorySchema>;
export type ThreadSourceTask = z.infer<typeof threadSourceTaskSchema>;
export type ThreadDetailReport = z.infer<typeof threadDetailReportSchema>;
export type ThreadEventPage = z.infer<typeof threadEventPageSchema>;
export type ThreadParams = z.infer<typeof threadParamsSchema>;
