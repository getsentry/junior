import type { AppContext } from "@/app/context-types";
import type { SlackAdapter } from "@chat-adapter/slack";
import { logWarn, withLogContext, withSpan } from "@/chat/logging";
import { queueCallback } from "@/chat/queue/callback";
import { type QueueMessageMetadata } from "@/chat/queue/provider";
import type { ConversationStore } from "@/chat/conversations/store";
import {
  conversationQueueMessageSchema,
  ConversationQueueMessageRejectedError,
  isConversationQueueMessageRejectedError,
  type ConversationQueueMessage,
  type ConversationWorkQueue,
} from "./queue";
import {
  createVercelConversationWorkQueue,
  resolveConversationWorkTopic,
} from "./vercel-queue";
import {
  processConversationWork,
  type ConversationWorkProcessResult,
  type ConversationWorkerResult,
  type ConversationWorkerContext,
} from "./worker";
import type { BeforeWorkStops } from "./store";
import { verifyConversationQueueMessage } from "./queue-signing";
import { settleConversationTitleWork } from "@/chat/services/conversation-title";

export const CONVERSATION_WORK_VISIBILITY_TIMEOUT_BUFFER_SECONDS = 30;

export interface ProcessConversationQueueMessageOptions {
  beforeWorkStops?: BeforeWorkStops | undefined;
  checkInIntervalMs?: number;
  conversationStore?: ConversationStore;
  /** Slack installation lookup for work that runs after the Run ends. */
  getSlackAdapter?: () => SlackAdapter;
  nowMs?: (() => number) | undefined;
  queue?: ConversationWorkQueue;
  run(context: ConversationWorkerContext): Promise<ConversationWorkerResult>;
  softYieldAfterMs?: number | undefined;
  /** Keep background work started by a turn, such as titles, alive. */
  waitUntil?: ((task: Promise<unknown>) => void) | undefined;
}

export interface VercelConversationWorkCallbackOptions extends ProcessConversationQueueMessageOptions {
  topic?: string;
  visibilityTimeoutSeconds?: number;
}

/** Parse the signed callback body before conversation work reaches the worker. */
function parseConversationQueueMessage(
  message: unknown,
): ConversationQueueMessage {
  const parsed = conversationQueueMessageSchema.safeParse(message);
  if (!parsed.success) {
    throw new Error("Conversation queue message is malformed");
  }
  return parsed.data;
}

/** Resolve queue visibility so redelivery waits past the host timeout boundary. */
export function resolveConversationWorkVisibilityTimeoutSeconds(
  app: Pick<AppContext, "config">,
  functionMaxDurationSeconds = app.config.functionMaxDurationSeconds,
): number {
  return (
    functionMaxDurationSeconds +
    CONVERSATION_WORK_VISIBILITY_TIMEOUT_BUFFER_SECONDS
  );
}

type QueueTelemetryMetadata = Pick<
  QueueMessageMetadata,
  "createdAt" | "deliveryCount" | "messageId" | "topicName"
>;

/**
 * Sentry queue attributes for the worker span. The span always sets the
 * messaging system and destination so the inherited Slack values do not win.
 */
function queueProcessAttributes(
  app: Pick<AppContext, "config" | "queue">,
  metadata: QueueTelemetryMetadata | undefined,
  nowMs: number,
): Record<string, unknown> {
  return {
    "messaging.destination.name":
      metadata?.topicName ?? resolveConversationWorkTopic(app),
    "messaging.system": app.queue.messagingSystem,
    ...(metadata && {
      "messaging.message.id": metadata.messageId,
      "messaging.message.receive.latency": nowMs - metadata.createdAt.getTime(),
      "messaging.message.retry.count": metadata.deliveryCount - 1,
    }),
  };
}

/**
 * Process one queue payload with the generic conversation worker.
 * Pass the queue metadata to record time in queue and retries on the span.
 */
export async function processConversationQueueMessage(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "conversationTitles"
    | "plugins"
    | "queue"
    | "sql"
    | "state"
    | "stores"
  >,
  message: unknown,
  options: ProcessConversationQueueMessageOptions,
  metadata?: QueueTelemetryMetadata,
): Promise<ConversationWorkProcessResult> {
  const parsed = parseConversationQueueMessage(message);
  try {
    return await withSpan(
      "conversation.work.process",
      "queue.process",
      { conversationId: parsed.conversationId, turnEngine: "main" },
      async (setSpanAttributes) => {
        try {
          const result = await processConversationWork(app, parsed, {
            beforeWorkStops: options.beforeWorkStops,
            checkInIntervalMs: options.checkInIntervalMs,
            conversationStore: options.conversationStore,
            getSlackAdapter: options.getSlackAdapter,
            nowMs: options.nowMs,
            queue: options.queue ?? createVercelConversationWorkQueue(app),
            run: options.run,
            softYieldAfterMs: options.softYieldAfterMs,
            state: app.state,
          });
          setSpanAttributes({ "app.worker.outcome": result.status });
          return result;
        } catch (error) {
          if (isConversationQueueMessageRejectedError(error)) {
            setSpanAttributes({ "app.worker.outcome": error.reason });
          }
          throw error;
        }
      },
      queueProcessAttributes(app, metadata, options.nowMs?.() ?? Date.now()),
    );
  } finally {
    // Turns start title work in the background. The worker owns it.
    options.waitUntil?.(
      settleConversationTitleWork(app, parsed.conversationId),
    );
  }
}

/**
 * Run one queue message through the worker without a queue push callback.
 * In-process queues use this. The callback's kill switch, request deadline,
 * and permanent rejection rules apply; signature checks do not.
 */
export async function consumeConversationQueueMessage(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "conversationTitles"
    | "plugins"
    | "queue"
    | "sql"
    | "state"
    | "stores"
  >,
  message: ConversationQueueMessage,
  options: VercelConversationWorkCallbackOptions & { messageId: string },
): Promise<void> {
  const nowMs = Date.now();
  await conversationWorkCallback(app, options).consume(message, {
    consumerGroup: "in_process",
    createdAt: new Date(nowMs),
    deliveryCount: 1,
    messageId: options.messageId,
    topicName: resolveConversationWorkTopic(app, options.topic),
  });
}

function logConversationQueueMessageRejected(
  reason: ConversationQueueMessageRejectedError["reason"] | string,
  metadata: QueueMessageMetadata,
  error?: unknown,
): void {
  const conversationId = isConversationQueueMessageRejectedError(error)
    ? error.conversationId
    : undefined;
  withLogContext({ conversationId }, () => {
    logWarn("conversation.queue.message.rejected", {
      "app.queue.consumer_group": metadata.consumerGroup,
      "app.queue.delivery_count": metadata.deliveryCount,
      "app.queue.message_id": metadata.messageId,
      "app.queue.reject_reason": reason,
      "app.queue.topic_name": metadata.topicName,
    });
  });
}

function conversationWorkCallback(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "conversationTitles"
    | "plugins"
    | "queue"
    | "sql"
    | "state"
    | "stores"
  >,
  options: VercelConversationWorkCallbackOptions,
) {
  return queueCallback<ConversationQueueMessage>(app, {
    // Conversation work stores and limits failed attempts in durable state.
    maxDeliveries: null,
    onRejected: logConversationQueueMessageRejected,
    permanentError: (error) =>
      isConversationQueueMessageRejectedError(error) ? error.reason : undefined,
    // Kill switch must ack before sign checks so a missing secret cannot retry.
    skip: (metadata) => {
      if (app.config.conversationWorkEnabled) {
        return false;
      }
      logWarn("conversation.work.processing.disabled", {
        "app.queue.consumer_group": metadata.consumerGroup,
        "app.queue.delivery_count": metadata.deliveryCount,
        "app.queue.message_id": metadata.messageId,
        "app.queue.topic_name": metadata.topicName,
      });
      return true;
    },
    run: async (message, metadata) => {
      await processConversationQueueMessage(app, message, options, metadata);
    },
    verify: (value) => verifyConversationQueueMessage(app, value),
    visibilityTimeoutSeconds:
      options.visibilityTimeoutSeconds ??
      resolveConversationWorkVisibilityTimeoutSeconds(app),
  });
}

/** Create the Vercel Queue push callback for conversation work nudges. */
export function createVercelConversationWorkCallback(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "conversationTitles"
    | "plugins"
    | "queue"
    | "sql"
    | "state"
    | "stores"
  >,
  options: VercelConversationWorkCallbackOptions,
): (request: Request) => Promise<Response> {
  return conversationWorkCallback(app, options).create();
}
