import type { AppContext } from "@/app/context-types";
import type { SlackAdapter } from "@chat-adapter/slack";
import { logWarn, withLogContext, withSpan } from "@/chat/logging";
import { queueCallback } from "@/chat/queue/callback";
import { type QueueMessageMetadata } from "@/queue/contract";
import type { ThreadStore } from "@/threads/store";
import {
  threadQueueMessageSchema,
  ThreadQueueMessageRejectedError,
  isThreadQueueMessageRejectedError,
  type ThreadQueueMessage,
  type ThreadWorkQueue,
} from "./queue";
import {
  createVercelThreadWorkQueue,
  resolveThreadWorkTopic,
} from "./vercel-queue";
import {
  processThreadWork,
  type ThreadWorkProcessResult,
  type ThreadWorkerResult,
  type ThreadWorkerContext,
} from "./worker";
import type { BeforeWorkStops } from "./store";
import { verifyThreadQueueMessage } from "./queue-signing";
import { settleThreadTitleWork } from "@/chat/services/thread-title";

export const THREAD_WORK_VISIBILITY_TIMEOUT_BUFFER_SECONDS = 30;

export interface ProcessThreadQueueMessageOptions {
  beforeWorkStops?: BeforeWorkStops | undefined;
  checkInIntervalMs?: number;
  conversationStore?: ThreadStore;
  /** Slack installation lookup for work that runs after the Run ends. */
  getSlackAdapter?: () => SlackAdapter;
  nowMs?: (() => number) | undefined;
  queue?: ThreadWorkQueue;
  run(context: ThreadWorkerContext): Promise<ThreadWorkerResult>;
  softYieldAfterMs?: number | undefined;
  /** Keep background work started by a turn, such as titles, alive. */
  waitUntil?: ((task: Promise<unknown>) => void) | undefined;
}

export interface VercelThreadWorkCallbackOptions extends ProcessThreadQueueMessageOptions {
  topic?: string;
  visibilityTimeoutSeconds?: number;
}

/** Parse the signed callback body before conversation work reaches the worker. */
function parseThreadQueueMessage(message: unknown): ThreadQueueMessage {
  const parsed = threadQueueMessageSchema.safeParse(message);
  if (!parsed.success) {
    throw new Error("Conversation queue message is malformed");
  }
  return parsed.data;
}

/** Resolve queue visibility so redelivery waits past the host timeout boundary. */
export function resolveThreadWorkVisibilityTimeoutSeconds(
  app: Pick<AppContext, "config">,
  functionMaxDurationSeconds = app.config.functionMaxDurationSeconds,
): number {
  return (
    functionMaxDurationSeconds + THREAD_WORK_VISIBILITY_TIMEOUT_BUFFER_SECONDS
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
      metadata?.topicName ?? resolveThreadWorkTopic(app),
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
export async function processThreadQueueMessage(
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
  options: ProcessThreadQueueMessageOptions,
  metadata?: QueueTelemetryMetadata,
): Promise<ThreadWorkProcessResult> {
  const parsed = parseThreadQueueMessage(message);
  try {
    return await withSpan(
      "conversation.work.process",
      "queue.process",
      { conversationId: parsed.conversationId, turnEngine: "main" },
      async (setSpanAttributes) => {
        try {
          const result = await processThreadWork(app, parsed, {
            beforeWorkStops: options.beforeWorkStops,
            checkInIntervalMs: options.checkInIntervalMs,
            conversationStore: options.conversationStore,
            getSlackAdapter: options.getSlackAdapter,
            nowMs: options.nowMs,
            queue: options.queue ?? createVercelThreadWorkQueue(app),
            run: options.run,
            softYieldAfterMs: options.softYieldAfterMs,
            state: app.state,
          });
          setSpanAttributes({ "app.worker.outcome": result.status });
          return result;
        } catch (error) {
          if (isThreadQueueMessageRejectedError(error)) {
            setSpanAttributes({ "app.worker.outcome": error.reason });
          }
          throw error;
        }
      },
      queueProcessAttributes(app, metadata, options.nowMs?.() ?? Date.now()),
    );
  } finally {
    // Turns start title work in the background. The worker owns it.
    options.waitUntil?.(settleThreadTitleWork(app, parsed.conversationId));
  }
}

/**
 * Run one queue message through the worker without a queue push callback.
 * In-process queues use this. The callback's kill switch, request deadline,
 * and permanent rejection rules apply; signature checks do not.
 */
export async function consumeThreadQueueMessage(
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
  message: ThreadQueueMessage,
  options: VercelThreadWorkCallbackOptions & { messageId: string },
): Promise<void> {
  const nowMs = Date.now();
  await threadWorkCallback(app, options).consume(message, {
    consumerGroup: "in_process",
    createdAt: new Date(nowMs),
    deliveryCount: 1,
    messageId: options.messageId,
    topicName: resolveThreadWorkTopic(app, options.topic),
  });
}

function logThreadQueueMessageRejected(
  reason: ThreadQueueMessageRejectedError["reason"] | string,
  metadata: QueueMessageMetadata,
  error?: unknown,
): void {
  const threadId = isThreadQueueMessageRejectedError(error)
    ? error.conversationId
    : undefined;
  withLogContext({ conversationId: threadId }, () => {
    logWarn("conversation.queue.message.rejected", {
      "app.queue.consumer_group": metadata.consumerGroup,
      "app.queue.delivery_count": metadata.deliveryCount,
      "app.queue.message_id": metadata.messageId,
      "app.queue.reject_reason": reason,
      "app.queue.topic_name": metadata.topicName,
    });
  });
}

function threadWorkCallback(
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
  options: VercelThreadWorkCallbackOptions,
) {
  return queueCallback<ThreadQueueMessage>(app, {
    // Conversation work stores and limits failed attempts in durable state.
    maxDeliveries: null,
    onRejected: logThreadQueueMessageRejected,
    permanentError: (error) =>
      isThreadQueueMessageRejectedError(error) ? error.reason : undefined,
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
      await processThreadQueueMessage(app, message, options, metadata);
    },
    verify: (value) => verifyThreadQueueMessage(app, value),
    visibilityTimeoutSeconds:
      options.visibilityTimeoutSeconds ??
      resolveThreadWorkVisibilityTimeoutSeconds(app),
  });
}

/** Create the Vercel Queue push callback for conversation work nudges. */
export function createVercelThreadWorkCallback(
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
  options: VercelThreadWorkCallbackOptions,
): (request: Request) => Promise<Response> {
  return threadWorkCallback(app, options).create();
}
