import * as z from "zod";
import { logWarn } from "@/chat/logging";
import type { QueueConsumer, QueueMessageMetadata } from "@/queue/contract";
import type { EngineContext } from "@/core/engine-context";
import { signedTopic } from "@/core/queue";
import { DELIVERY_RETRY_TOPIC } from "@/delivery/topic";

const deliveryRetryMessageSchema = z
  .object({
    threadId: z.string().min(1),
    destinationKey: z.string().min(1),
    traceContext: z
      .object({ trace: z.string().min(1) })
      .strict()
      .optional(),
  })
  .strict();

export type DeliveryStream = { threadId: string; destinationKey: string };

export function deliveryStreamLockKey({
  threadId,
  destinationKey,
}: DeliveryStream): string {
  return `junior:delivery:${threadId}:${destinationKey}`;
}

const deliveryRetryTopic = signedTopic<DeliveryStream>({
  topic: DELIVERY_RETRY_TOPIC,
  sign: {
    context: "junior.delivery_retry.v1",
    schema: deliveryRetryMessageSchema,
    signatureVersion: "v1",
    parts: (message) => [
      message.threadId,
      message.destinationKey,
      message.traceContext?.trace ?? "",
    ],
  },
  onRejected: (attributes) =>
    logWarn("delivery.retry.queue_message.rejected", attributes),
  attributes: (message) => ({
    "gen_ai.conversation.id": message.threadId,
  }),
});

export async function publishDeliveryRetry(
  ctx: Pick<EngineContext, "queue" | "queueSecret" | "tracer">,
  stream: DeliveryStream,
  options: { delayMs: number; idempotencyKey?: string },
): Promise<void> {
  await deliveryRetryTopic.publish(ctx, stream, options);
}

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
        threadId: message.threadId,
        destinationKey: message.destinationKey,
      },
      metadata,
    ),
  );
}
