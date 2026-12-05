// The queue message that tries one stream of replies again: the pending
// replies of one Conversation to one Destination. Delivery sends it after a
// retryable failure or a held lock, and the sweep sends it for a stream that
// no message will send. Its handler sends the whole Conversation, at least
// once.
import * as z from "zod";
import { logWarn } from "@/chat/logging";
import type {
  QueueConsumer,
  QueueMessageMetadata,
} from "@/chat/queue/provider";
import type { EngineContext } from "@/core/engine-context";
import { signedTopic } from "@/core/queue";
import { DELIVERY_RETRY_TOPIC } from "@/delivery/topic";

const deliveryRetryMessageSchema = z
  .object({
    conversationId: z.string().min(1),
    destinationKey: z.string().min(1),
    traceContext: z
      .object({ trace: z.string().min(1) })
      .strict()
      .optional(),
  })
  .strict();

/** One stream of replies: a Conversation's replies to one Destination. */
export type DeliveryStream = { conversationId: string; destinationKey: string };

/** The advisory lock that one sender of a stream holds while it sends. */
export function deliveryStreamLockKey({
  conversationId,
  destinationKey,
}: DeliveryStream): string {
  return `junior:delivery:${conversationId}:${destinationKey}`;
}

const deliveryRetryTopic = signedTopic<DeliveryStream>({
  topic: DELIVERY_RETRY_TOPIC,
  sign: {
    context: "junior.delivery_retry.v1",
    schema: deliveryRetryMessageSchema,
    signatureVersion: "v1",
    parts: (message) => [
      message.conversationId,
      message.destinationKey,
      message.traceContext?.trace ?? "",
    ],
  },
  onRejected: (attributes) =>
    logWarn("delivery.retry.queue_message.rejected", attributes),
  attributes: (message) => ({
    "gen_ai.conversation.id": message.conversationId,
  }),
});

/**
 * Sends the message that tries the stream again, after `delayMs`. Sends with
 * the same `idempotencyKey` are one message.
 */
export async function publishDeliveryRetry(
  ctx: Pick<EngineContext, "queue" | "queueSecret" | "tracer">,
  stream: DeliveryStream,
  options: { delayMs: number; idempotencyKey?: string },
): Promise<void> {
  await deliveryRetryTopic.publish(ctx, stream, options);
}

/**
 * Reads the messages that try a stream again: it checks that this deployment
 * sent each one, then calls `handle`.
 */
export function readDeliveryRetryMessages(
  ctx: Pick<
    EngineContext,
    "queue" | "leaseMs" | "queueSecret" | "log" | "tracer"
  >,
  handle: (
    stream: DeliveryStream,
    metadata: QueueMessageMetadata,
  ) => Promise<void>,
): QueueConsumer {
  return deliveryRetryTopic.consumer(ctx, (message, metadata) =>
    handle(
      {
        conversationId: message.conversationId,
        destinationKey: message.destinationKey,
      },
      metadata,
    ),
  );
}
