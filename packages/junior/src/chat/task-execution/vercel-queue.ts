import { getChatConfig } from "@/chat/config";
import { withSpan } from "@/chat/logging";
import { getQueueProvider, type QueueProvider } from "@/chat/queue/provider";
import { DEFAULT_CONVERSATION_WORK_QUEUE_TOPIC } from "@/chat/queue/topics";
import type {
  ConversationQueueMessage,
  ConversationQueueSendOptions,
  ConversationQueueSendResult,
  ConversationWorkQueue,
} from "./queue";
import {
  CONVERSATION_WORK_QUEUE_SIGNATURE_MAX_SKEW_MS,
  signConversationQueueMessage,
} from "./queue-signing";

export const CONVERSATION_WORK_QUEUE_RETENTION_SECONDS =
  CONVERSATION_WORK_QUEUE_SIGNATURE_MAX_SKEW_MS / 1000;
export interface VercelConversationWorkQueueOptions {
  client?: Pick<QueueProvider, "send" | "messagingSystem">;
  retentionSeconds?: number;
  topic?: string | undefined;
}

function toDelaySeconds(
  options: ConversationQueueSendOptions | undefined,
): number | undefined {
  if (!options?.delayMs || options.delayMs <= 0) {
    return undefined;
  }
  return Math.ceil(options.delayMs / 1000);
}

/** Resolve the conversation work topic: the given topic, config, then the default. */
export function resolveConversationWorkTopic(topic?: string): string {
  return (
    topic?.trim() ||
    getChatConfig().queue.conversationWorkTopic ||
    DEFAULT_CONVERSATION_WORK_QUEUE_TOPIC
  );
}

/**
 * Create the Vercel Queue implementation for conversation wake-up nudges.
 * Each send reads the topic and the queue provider of the current app.
 */
export function createVercelConversationWorkQueue(
  options: VercelConversationWorkQueueOptions = {},
): ConversationWorkQueue {
  return {
    async send(
      message: ConversationQueueMessage,
      sendOptions?: ConversationQueueSendOptions,
    ): Promise<ConversationQueueSendResult> {
      const topic = resolveConversationWorkTopic(options.topic);
      const client = options.client ?? getQueueProvider();
      const payload = signConversationQueueMessage(message);
      return await withSpan(
        "conversation.work.publish",
        "queue.publish",
        { conversationId: message.conversationId },
        async (setSpanAttributes) => {
          const result = await client.send(topic, payload, {
            idempotencyKey: sendOptions?.idempotencyKey,
            delaySeconds: toDelaySeconds(sendOptions),
            retentionSeconds:
              options.retentionSeconds ??
              CONVERSATION_WORK_QUEUE_RETENTION_SECONDS,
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

/** Return the default production conversation work queue. */
export function getVercelConversationWorkQueue(): ConversationWorkQueue {
  return createVercelConversationWorkQueue();
}
