import type { AppContext } from "@/app/context-types";
import {
  findTag,
  objectTypeSchema,
  startsWithTag,
} from "@sentry/junior-plugin-api";
import { legacyIsInheritedForkHistory } from "@/chat/child-agents/fork-history";
import { isParentMessageAuthor } from "@/chat/child-agents/parent-message";
import {
  AGENT_MESSAGE_EVENT_TYPE,
  AGENT_UPDATE_EVENT_TYPE,
  TOP_LEVEL_AGENT_MESSAGE_EVENT_TYPE,
} from "@/chat/child-agents/result-event-type";
import { isRuntimeInputText } from "@/chat/input-tags";
import { readMessageAttachments } from "@/chat/attachments/input";
import { readMessageCardRefs } from "@/conversations/cards";
import type { ConversationEvent } from "@/conversations/history";
import { renderJuniorNativeConversationEvent } from "@/conversations/structured-events";
import { SYSTEM_IDENTITY_ID } from "@/chat/identities/actor";
import { renderPluginConversationEvent } from "@/chat/plugins/conversation-events";
import { inboxItemChangeRecordSchema } from "@/inbox/change-record";
import { buildSentryEventUrl } from "@/chat/sentry-links";
import { compactionDetailsSchema } from "@/chat/services/context-compaction-plan";
import * as z from "zod";
import {
  conversationEventModel,
  conversationEventModelCall,
} from "./event-model";
import {
  conversationReportEventSchema,
  conversationReportMessageEventSchema,
  type ConversationReportEvent,
  type ConversationReportEventData,
} from "./schema/conversation";

/** Canonical event types that can contribute to the reporting projection. */
export const conversationReportSourceEventTypes = [
  "message",
  "message_handled",
  "assistant_message",
  "tool_result",
  "tool_execution_started",
  "guardian_action_reviewed",
  "turn_started",
  "turn_context",
  "structured_event",
  "attachments_delivered",
  "reply_posted",
  "turn_completed",
  "turn_failed",
  "compaction",
  "subagent_started",
  "subagent_ended",
] as const;

const reportingAssistantMessageSchema = z
  .object({
    type: z.literal("assistant_message"),
    content: z.array(z.unknown()),
  })
  .passthrough();

const reportingToolCallPartSchema = z
  .object({
    type: z.literal("toolCall"),
    id: z.string().min(1),
    name: z.string().min(1),
    arguments: z.unknown(),
  })
  .passthrough();

const reportingToolResultMessageSchema = z
  .object({
    type: z.literal("tool_result"),
    toolCallId: z.string().min(1),
    toolName: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
    content: z.array(z.unknown()),
    details: z.unknown().optional(),
    isError: z.boolean().optional(),
  })
  .passthrough();

const reportingToolResultDetailsSchema = z
  .object({
    ok: z.boolean().optional(),
    status: z.string().optional(),
  })
  .passthrough();

const reportingTextPartSchema = z
  .object({ type: z.literal("text"), text: z.string() })
  .passthrough();

const reportingReasoningPartSchema = z
  .object({
    type: z.literal("thinking"),
    thinking: z.string(),
    redacted: z.literal(true).optional(),
  })
  .passthrough();

const reportingMediaPartSchema = z
  .object({
    type: z.enum(["image", "audio"]),
    mimeType: z.string().min(1).optional(),
  })
  .passthrough();

const reportingMessageAuthorSchema = z
  .object({
    fullName: z.string().min(1).optional(),
    userId: z.string().min(1).optional(),
    userName: z.string().min(1).optional(),
  })
  .passthrough();

type ReportingModelContentPart =
  | { type: "text"; text: string }
  | { type: "image" | "audio"; mimeType?: string };

type ToolStart = {
  createdAtMs: number;
  name: string;
  seq: number;
};

/** Retain model-visible text and media descriptors, dropping all opaque fields. */
function sanitizeModelContentPart(
  value: unknown,
): ReportingModelContentPart | undefined {
  const text = reportingTextPartSchema.safeParse(value);
  if (text.success) return { type: "text", text: text.data.text };

  const media = reportingMediaPartSchema.safeParse(value);
  if (!media.success) return undefined;
  return {
    type: media.data.type,
    ...(media.data.mimeType ? { mimeType: media.data.mimeType } : undefined),
  };
}

/** Convert allowlisted Pi content parts into the reporting result value. */
function modelVisibleToolOutput(content: unknown[]): unknown {
  const sanitized = content
    .map(sanitizeModelContentPart)
    .filter((part) => part !== undefined);
  if (sanitized.length === 0) return undefined;
  if (sanitized.length !== 1) return sanitized;

  const only = sanitized[0]!;
  return only.type === "text" ? only.text : only;
}

function reportMessageActorIdentity(
  data: Extract<ConversationEvent["data"], { type: "message" }>,
): Extract<ConversationReportEventData, { type: "message" }>["actorIdentity"] {
  if (data.role !== "user") return undefined;
  const author = reportingMessageAuthorSchema.safeParse(data.meta?.["author"]);
  if (!author.success) return undefined;
  const actorIdentity = {
    ...(author.data.fullName ? { fullName: author.data.fullName } : undefined),
    ...(author.data.userId ? { slackUserId: author.data.userId } : undefined),
    ...(author.data.userName
      ? { slackUserName: author.data.userName }
      : undefined),
  };
  return Object.keys(actorIdentity).length > 0 ? actorIdentity : undefined;
}

// An earlier core release stored an agent's input to a Conversation as a
// user message with no meta, under the Identity of the person whose child
// sent it. Main stores it as an Event, so these rows read as one too. A
// child's update while it still works is also an `<agent-message>`, so it
// reads as the child's message, which the dashboard keeps visible.
function legacyAgentInputEventType(
  data: Extract<ConversationEvent["data"], { type: "message" }>,
): string | undefined {
  if (data.role !== "user" || data.meta || !isRuntimeInputText(data.text)) {
    return undefined;
  }
  if (!startsWithTag(data.text, ["agent-message"])) {
    return AGENT_UPDATE_EVENT_TYPE;
  }
  return findTag(data.text, "agent-message")?.opening.includes(
    'source="top_level_agent"',
  )
    ? TOP_LEVEL_AGENT_MESSAGE_EVENT_TYPE
    : AGENT_MESSAGE_EVENT_TYPE;
}

/**
 * Mark a child's input that its parent agent wrote, so the dashboard does not
 * show the person who started the root as its author. Rows from earlier
 * releases store the id of the work that wrote them at the
 * `agentInvocationId` meta key. A parent message names its author.
 */
export function reportParentAgentInput(message: {
  agentInvocationId: unknown;
  authorUserId: unknown;
}): { fromParentAgent: true } | undefined {
  return typeof message.agentInvocationId === "string" ||
    isParentMessageAuthor({ userId: message.authorUserId })
    ? { fromParentAgent: true }
    : undefined;
}

/** Project native assistant tool calls through the existing reporting shape. */
function reportToolCalls(args: {
  canExposePayload: boolean;
  createdAtMs: number;
  message: unknown;
  seq: number;
}): ConversationReportEventData | undefined {
  const message = reportingAssistantMessageSchema.safeParse(args.message);
  if (!message.success) return undefined;

  const calls = message.data.content.flatMap((part) => {
    const call = reportingToolCallPartSchema.safeParse(part);
    if (!call.success) return [];
    return [
      {
        toolCallId: call.data.id,
        name: call.data.name,
        status: "running" as const,
        startedAt: new Date(args.createdAtMs).toISOString(),
        startedSeq: args.seq,
        ...(args.canExposePayload && call.data.arguments !== undefined
          ? { input: call.data.arguments }
          : undefined),
      },
    ];
  });
  return calls.length > 0 ? { type: "tool_calls", calls } : undefined;
}

/** Project assistant reasoning with tool ids retained only for display order. */
function reportAssistantMessage(args: {
  canExposePayload: boolean;
  createdAtMs: number;
  message: unknown;
  seq: number;
}): ConversationReportEventData | undefined {
  const message = reportingAssistantMessageSchema.safeParse(args.message);
  if (!message.success) return undefined;

  const hasReasoning = message.data.content.some((part) => {
    const reasoning = reportingReasoningPartSchema.safeParse(part);
    return (
      reasoning.success &&
      reasoning.data.redacted !== true &&
      reasoning.data.thinking.trim().length > 0
    );
  });
  if (!hasReasoning)
    return reportToolCalls(args) ?? { type: "assistant_message", parts: [] };

  const reasoningParts: Extract<
    ConversationReportEventData,
    { type: "assistant_message" }
  >["parts"] = [];
  const assistantParts: NonNullable<
    Extract<ConversationReportEventData, { type: "tool_calls" }>["assistant"]
  >["parts"] = [];
  for (const part of message.data.content) {
    const reasoning = reportingReasoningPartSchema.safeParse(part);
    if (reasoning.success) {
      if (
        reasoning.data.redacted !== true &&
        reasoning.data.thinking.trim().length > 0
      ) {
        const projected = {
          type: "reasoning" as const,
          ...(args.canExposePayload
            ? { text: reasoning.data.thinking }
            : { redacted: true as const }),
        };
        reasoningParts.push(projected);
        assistantParts.push(projected);
      }
      continue;
    }

    const call = reportingToolCallPartSchema.safeParse(part);
    if (call.success) {
      assistantParts.push({
        type: "tool_call" as const,
        toolCallId: call.data.id,
      });
    }
  }
  const toolCalls = reportToolCalls(args);
  if (toolCalls?.type === "tool_calls") {
    return { ...toolCalls, assistant: { parts: assistantParts } };
  }
  return reasoningParts.length > 0
    ? { type: "assistant_message", parts: reasoningParts }
    : undefined;
}

/** Project a native tool result without exposing host-only result details. */
function reportToolResult(args: {
  canExposePayload: boolean;
  message: unknown;
  start?: ToolStart;
}): ConversationReportEventData | undefined {
  const message = reportingToolResultMessageSchema.safeParse(args.message);
  if (!message.success) return undefined;

  const details = reportingToolResultDetailsSchema.safeParse(
    message.data.details,
  );
  const outcome =
    message.data.isError === true ||
    (details.success &&
      (details.data.ok === false || details.data.status === "error"))
      ? "error"
      : "completed";
  const output = modelVisibleToolOutput(message.data.content);
  const name = message.data.toolName ?? message.data.name ?? args.start?.name;
  if (!name) return undefined;
  return {
    type: "tool_calls",
    calls: [
      {
        toolCallId: message.data.toolCallId,
        name,
        status: outcome,
        ...(args.start
          ? {
              startedAt: new Date(args.start.createdAtMs).toISOString(),
              startedSeq: args.start.seq,
            }
          : undefined),
        ...(args.canExposePayload && output !== undefined
          ? { output }
          : undefined),
      },
    ],
  };
}

/** Return tool result ids that may need start metadata from outside a page. */
export function conversationReportToolResultIds(
  events: ConversationEvent[],
): string[] {
  return [
    ...new Set(
      events.flatMap((event) => {
        const result = reportingToolResultMessageSchema.safeParse(event.data);
        return result.success ? [result.data.toolCallId] : [];
      }),
    ),
  ];
}

const storedMessageEventsSchema = z.array(conversationReportMessageEventSchema);

/** Read the Events listed on a message that holds several Events. */
function reportMessageEvents(
  meta: Record<string, unknown> | undefined,
): { events: z.output<typeof storedMessageEventsSchema> } | undefined {
  const parsed = storedMessageEventsSchema.safeParse(meta?.["events"]);
  return parsed.success ? { events: parsed.data } : undefined;
}

const storedInboxItemChangesSchema = z
  .array(inboxItemChangeRecordSchema)
  .min(1);

/** Read the Inbox item changes that a message records. */
function reportInboxItemChanges(
  meta: Record<string, unknown> | undefined,
):
  | { reviewItemChanges: z.output<typeof storedInboxItemChangesSchema> }
  | undefined {
  const parsed = storedInboxItemChangesSchema.safeParse(
    meta?.["reviewItemChanges"],
  );
  return parsed.success ? { reviewItemChanges: parsed.data } : undefined;
}

// The report has no `cancelled` state. A cancelled Turn has no reply.
const TURN_COMPLETED_STATES = {
  success: "succeeded",
  no_reply: "no_reply",
  cancelled: "no_reply",
  blocked: "blocked",
} as const satisfies Record<
  Extract<ConversationEvent["data"], { type: "turn_completed" }>["outcome"],
  string
>;

function reportEventData(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: {
    canExposePayload: boolean;
    data: ConversationEvent["data"];
  },
): ConversationReportEventData | undefined {
  const { data } = args;
  if (data.type === "structured_event") {
    if (!args.canExposePayload) return undefined;
    const presentation =
      data.namespace === "junior"
        ? renderJuniorNativeConversationEvent(data)
        : renderPluginConversationEvent(app, data);
    if (!presentation) return undefined;
    return {
      type: "structured_event",
      namespace: data.namespace,
      name: data.name,
      version: data.version,
      ...(data.turnId ? { turnId: data.turnId } : undefined),
      presentation,
    };
  }
  switch (data.type) {
    case "message": {
      const actorIdentity = args.canExposePayload
        ? reportMessageActorIdentity(data)
        : undefined;
      const legacyEventType = legacyAgentInputEventType(data);
      const parentInput = reportParentAgentInput({
        agentInvocationId: data.meta?.["agentInvocationId"],
        authorUserId: reportingMessageAuthorSchema.safeParse(
          data.meta?.["author"],
        ).data?.userId,
      });
      return {
        type: "message",
        messageId: data.messageId,
        role: data.role,
        ...(data.meta?.["source"] === "web" || data.meta?.["source"] === "slack"
          ? { source: data.meta["source"] }
          : undefined),
        ...(actorIdentity ? { actorIdentity } : undefined),
        ...(args.canExposePayload &&
        data.role === "user" &&
        !legacyEventType &&
        data.authorIdentityId &&
        data.authorIdentityId !== SYSTEM_IDENTITY_ID
          ? { actorIdentityId: data.authorIdentityId }
          : undefined),
        ...parentInput,
        ...(args.canExposePayload
          ? reportInboxItemChanges(data.meta)
          : undefined),
        eventObjectType: objectTypeSchema.safeParse(
          data.meta?.["eventObjectType"],
        ).data,
        ...(typeof data.meta?.["eventType"] === "string"
          ? { eventType: data.meta["eventType"] }
          : legacyEventType
            ? { eventType: legacyEventType }
            : undefined),
        ...(typeof data.meta?.["eventNamespace"] === "string"
          ? { eventNamespace: data.meta["eventNamespace"] }
          : undefined),
        ...(typeof data.meta?.["eventStatus"] === "string"
          ? { eventStatus: data.meta["eventStatus"] }
          : undefined),
        ...(typeof data.meta?.["eventWatchId"] === "string"
          ? { eventWatchId: data.meta["eventWatchId"] }
          : undefined),
        ...(args.canExposePayload &&
        typeof data.meta?.["eventIdentifier"] === "string"
          ? { eventIdentifier: data.meta["eventIdentifier"] }
          : undefined),
        ...(typeof data.meta?.["explicitMention"] === "boolean"
          ? { explicitMention: data.meta["explicitMention"] }
          : undefined),
        ...(data.meta?.["quiet"] === true
          ? { quiet: true as const }
          : undefined),
        ...(args.canExposePayload &&
        typeof data.meta?.["trustedSummary"] === "string"
          ? { trustedSummary: data.meta["trustedSummary"] }
          : undefined),
        ...(args.canExposePayload ? reportMessageEvents(data.meta) : undefined),
        ...(args.canExposePayload &&
        (data.meta?.["cards"] || data.meta?.["objectCards"])
          ? { cards: readMessageCardRefs(data.meta) }
          : undefined),
        ...(args.canExposePayload
          ? {
              // A Parent message is stored as the child model's input. The
              // Turn keeps the parent's own words as its request text.
              text:
                parentInput && typeof data.meta?.["requestText"] === "string"
                  ? data.meta["requestText"]
                  : data.text,
              ...(data.meta?.["attachments"]
                ? {
                    attachments: readMessageAttachments(
                      data.meta["attachments"],
                    ),
                  }
                : undefined),
            }
          : { redacted: true as const }),
      };
    }
    case "message_handled":
      return {
        type: "message_handled",
        messageId: data.messageId,
      };
    case "turn_started":
      return {
        type: "turn_lifecycle",
        turnId: data.turnId,
        state: "started",
        ...(data.inputMessageIds.length > 0
          ? { inputMessageIds: data.inputMessageIds }
          : undefined),
      };
    case "turn_context":
      if (!args.canExposePayload) {
        return undefined;
      }
      return {
        type: "turn_context",
        turnId: data.turnId,
        pluginName: data.pluginName,
        kind: data.kind,
        version: data.version,
        content: data.content,
      };
    case "attachments_delivered":
      if (!args.canExposePayload) {
        return undefined;
      }
      return {
        type: "attachments_delivered",
        attachments: data.attachments,
      };
    case "reply_posted":
      if (!args.canExposePayload) {
        return undefined;
      }
      return {
        type: "reply_posted",
        plugin: data.plugin,
        text: data.text,
        ...(data.url ? { url: data.url } : undefined),
      };
    case "guardian_action_reviewed":
      return {
        type: "guardian_action_reviewed",
        turnId: data.turnId,
        toolCallId: data.toolCallId,
        toolName: data.toolName,
        decision: data.decision,
        ...(data.rule ? { rule: data.rule } : undefined),
        ...(data.reason ? { reason: data.reason } : undefined),
        ...(data.riskLevel ? { riskLevel: data.riskLevel } : undefined),
        ...(data.userAuthorization
          ? { userAuthorization: data.userAuthorization }
          : undefined),
      };
    case "turn_completed":
      return {
        type: "turn_lifecycle",
        turnId: data.turnId,
        state: TURN_COMPLETED_STATES[data.outcome],
      };
    case "turn_failed": {
      const eventId = data.eventId;
      const sentryEventUrl = eventId
        ? buildSentryEventUrl(app, eventId)
        : undefined;
      return {
        type: "turn_lifecycle",
        turnId: data.turnId,
        state: "failed",
        failureCode: data.failureCode,
        ...(data.failureReason
          ? { failureReason: data.failureReason }
          : undefined),
        // Slack failure replies already show event ids, so keep them on the
        // conversation report too.
        ...(eventId ? { eventId } : undefined),
        ...(sentryEventUrl ? { sentryEventUrl } : undefined),
      };
    }
    case "compaction": {
      const details = compactionDetailsSchema.safeParse(data.details);
      return {
        type: "compaction",
        modelId: data.modelId,
        ...(args.canExposePayload && data.summary
          ? { summary: data.summary }
          : undefined),
        ...(details.success ? { details: details.data } : undefined),
      };
    }
    default:
      // Unsupported and host-only facts do not affect this observational view.
      return undefined;
  }
}

// The child name, task, and title are model content, so they follow payload
// access.
function reportSubagentLabel(
  data: Extract<ConversationEvent["data"], { type: "subagent_started" }>,
  canExposePayload: boolean,
): { agentName?: string; task?: string; title?: string } {
  if (!canExposePayload) return {};
  return {
    ...(data.agentName ? { agentName: data.agentName } : undefined),
    ...(data.task ? { task: data.task } : undefined),
    ...(data.title ? { title: data.title } : undefined),
  };
}

// A child with no row, or a page counted before its kinds are read, shows as
// a Task: only a Thread links to a page of its own.
function childKind(
  threadIds: ReadonlySet<string> | undefined,
  conversationId: string,
): "thread" | "task" {
  return threadIds?.has(conversationId) ? "thread" : "task";
}

/**
 * Project canonical events into the ordered reporting boundary.
 *
 * `canExposePayload` must come from the authorized conversation-detail policy;
 * this projection never derives visibility or authorization from event data.
 */
export function projectConversationReportEventPage(args: {
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >;
  canExposePayload: boolean;
  /** Child Conversations that subagent events name and that are Threads. */
  threadIds?: ReadonlySet<string>;
  events: ConversationEvent[];
  /** The Conversation's first event. */
  firstEvent?: ConversationEvent;
  subagentStartEvents?: ConversationEvent[];
  toolStartEvents?: ConversationEvent[];
  modelContextEvents?: ConversationEvent[];
}): ConversationReportEvent[] {
  const subagentStarts = new Map<
    string,
    {
      createdAtMs: number;
      data: Extract<ConversationEvent["data"], { type: "subagent_started" }>;
      seq: number;
    }
  >();
  for (const event of args.subagentStartEvents ?? []) {
    if (event.data.type === "subagent_started") {
      subagentStarts.set(event.data.subagentInvocationId, {
        createdAtMs: event.createdAtMs,
        data: event.data,
        seq: event.seq,
      });
    }
  }
  const toolStarts = new Map<string, ToolStart>();
  for (const event of args.toolStartEvents ?? []) {
    if (event.data.type === "tool_execution_started") {
      const current = toolStarts.get(event.data.toolCallId);
      if (!current || event.seq < current.seq) {
        toolStarts.set(event.data.toolCallId, {
          createdAtMs: event.createdAtMs,
          name: event.data.toolName,
          seq: event.seq,
        });
      }
    }
  }
  const projected: ConversationReportEvent[] = [];
  let model: ConversationReportEvent["model"];
  for (const event of args.modelContextEvents ?? []) {
    if (legacyIsInheritedForkHistory(event, args.firstEvent)) continue;
    model = conversationEventModel(event.data, model);
    if (
      event.data.type === "turn_completed" ||
      event.data.type === "turn_failed"
    )
      model = undefined;
  }

  for (const event of args.events) {
    if (legacyIsInheritedForkHistory(event, args.firstEvent)) continue;
    model = conversationEventModel(event.data, model);
    const eventModel = model;
    const modelCall = conversationEventModelCall(event.data);
    if (
      event.data.type === "turn_completed" ||
      event.data.type === "turn_failed"
    )
      model = undefined;
    let data: ConversationReportEventData | undefined;
    if (
      event.data.type === "assistant_message" ||
      event.data.type === "tool_result"
    ) {
      const reportArgs = {
        canExposePayload: args.canExposePayload,
        createdAtMs: event.createdAtMs,
        message: event.data,
        seq: event.seq,
      };
      const result = reportingToolResultMessageSchema.safeParse(event.data);
      const start = result.success
        ? toolStarts.get(result.data.toolCallId)
        : undefined;
      data =
        reportAssistantMessage(reportArgs) ??
        reportToolResult({
          canExposePayload: args.canExposePayload,
          message: event.data,
          ...(start && start.seq < event.seq ? { start } : undefined),
        });
    } else if (event.data.type === "tool_execution_started") {
      toolStarts.set(event.data.toolCallId, {
        createdAtMs: event.createdAtMs,
        name: event.data.toolName,
        seq: event.seq,
      });
      data = {
        type: "tool_calls",
        calls: [
          {
            toolCallId: event.data.toolCallId,
            name: event.data.toolName,
            status: "running",
            startedAt: new Date(event.createdAtMs).toISOString(),
            startedSeq: event.seq,
          },
        ],
      };
    } else if (event.data.type === "subagent_started") {
      subagentStarts.set(event.data.subagentInvocationId, {
        createdAtMs: event.createdAtMs,
        data: event.data,
        seq: event.seq,
      });
      data = {
        type: "subagent",
        startedSeq: event.seq,
        startedAt: new Date(event.createdAtMs).toISOString(),
        childConversationId: event.data.childConversationId,
        childKind: childKind(args.threadIds, event.data.childConversationId),
        subagentKind: event.data.subagentKind,
        ...reportSubagentLabel(event.data, args.canExposePayload),
        status: "running",
        ...(event.data.parentToolCallId
          ? { parentToolCallId: event.data.parentToolCallId }
          : undefined),
      };
    } else if (event.data.type === "subagent_ended") {
      const started = subagentStarts.get(event.data.subagentInvocationId);
      if (started && started.seq < event.seq) {
        data = {
          type: "subagent",
          startedSeq: started.seq,
          startedAt: new Date(started.createdAtMs).toISOString(),
          childConversationId: started.data.childConversationId,
          childKind: childKind(
            args.threadIds,
            started.data.childConversationId,
          ),
          subagentKind: started.data.subagentKind,
          ...reportSubagentLabel(started.data, args.canExposePayload),
          ...(started.data.parentToolCallId
            ? { parentToolCallId: started.data.parentToolCallId }
            : undefined),
          status:
            event.data.outcome === "success" ? "completed" : event.data.outcome,
        };
        subagentStarts.delete(event.data.subagentInvocationId);
      }
    } else {
      data = reportEventData(args.app, {
        canExposePayload: args.canExposePayload,
        data: event.data,
      });
    }
    if (!data) continue;

    projected.push(
      // oxlint-disable-next-line junior/no-response-schema-parse -- Stored read: each stored event payload is checked here, and MCP readers use the result with no other parse.
      conversationReportEventSchema.parse({
        seq: event.seq,
        createdAt: new Date(event.createdAtMs).toISOString(),
        data,
        ...(eventModel ? { model: eventModel } : undefined),
        ...(modelCall ? { modelCall } : undefined),
      }),
    );
  }

  return projected;
}
