import { withSpan } from "@/chat/logging";
import type { AppContext } from "@/app/context-types";
import type { QueueProvider } from "@/queue/contract";
import { DEFAULT_CONVERSATION_WORK_QUEUE_TOPIC } from "@/chat/queue/topics";
import type {
  ThreadQueueMessage,
  ThreadQueueSendOptions,
  ThreadQueueSendResult,
  ThreadWorkQueue,
} from "./queue";
import {
  THREAD_WORK_QUEUE_SIGNATURE_MAX_SKEW_MS,
  signThreadQueueMessage,
} from "./queue-signing";

export const THREAD_WORK_QUEUE_RETENTION_SECONDS =
  THREAD_WORK_QUEUE_SIGNATURE_MAX_SKEW_MS / 1000;
export interface VercelThreadWorkQueueOptions {
  client?: Pick<QueueProvider, "send" | "messagingSystem">;
  retentionSeconds?: number;
  topic?: string | undefined;
}

function toDelaySeconds(
  options: ThreadQueueSendOptions | undefined,
): number | undefined {
  if (!options?.delayMs || options.delayMs <= 0) {
    return undefined;
  }
  return Math.ceil(options.delayMs / 1000);
}

/** Resolve the conversation work topic: the given topic, config, then the default. */
export function resolveThreadWorkTopic(
  app: Pick<AppContext, "config">,
  topic?: string,
): string {
  return (
    topic?.trim() ||
    app.config.queue.conversationWorkTopic ||
    DEFAULT_CONVERSATION_WORK_QUEUE_TOPIC
  );
}

/**
 * Create the Vercel Queue implementation for conversation wake-up nudges.
 * Each send reads the topic and the queue provider of the given app.
 */
export function createVercelThreadWorkQueue(
  app: Pick<AppContext, "config" | "queue">,
  options: VercelThreadWorkQueueOptions = {},
): ThreadWorkQueue {
  return {
    async send(
      message: ThreadQueueMessage,
      sendOptions?: ThreadQueueSendOptions,
    ): Promise<ThreadQueueSendResult> {
      const topic = resolveThreadWorkTopic(app, options.topic);
      const client = options.client ?? app.queue;
      const payload = signThreadQueueMessage(app, message);
      return await withSpan(
        "conversation.work.publish",
        "queue.publish",
        { conversationId: message.conversationId },
        async (setSpanAttributes) => {
          const result = await client.send(topic, payload, {
            idempotencyKey: sendOptions?.idempotencyKey,
            delaySeconds: toDelaySeconds(sendOptions),
            retentionSeconds:
              options.retentionSeconds ?? THREAD_WORK_QUEUE_RETENTION_SECONDS,
          });
          if (!result.messageId) {
            return {};
          }
          setSpanAttributes({ "messaging.message.id": result.messageId });
          return { messageId: result.messageId };
        },
        {
          "messaging.destination.name": topic,
          // The queue provider sends the payload as these UTF-8 JSON bytes.
          "messaging.message.body.size": Buffer.byteLength(
            JSON.stringify(payload),
          ),
          "messaging.system": client.messagingSystem,
        },
      );
    },
  };
}
