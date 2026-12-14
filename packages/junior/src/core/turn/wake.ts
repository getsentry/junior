import * as z from "zod";
import type { QueueConsumer, QueueMessageMetadata } from "@/queue/contract";
import type { EngineContext } from "@/core/engine-context";
import { signedTopic } from "@/core/queue";

const wakeMessageSchema = z
  .object({
    conversationId: z.string().min(1),
    traceContext: z
      .object({ trace: z.string().min(1) })
      .strict()
      .optional(),
  })
  .strict();

type WakeMessage = { conversationId: string };

const wakeTopic = signedTopic<WakeMessage>({
  topic: (queue) => queue.wakeTopic,
  sign: {
    context: "junior.turn_wake.v1",
    schema: wakeMessageSchema,
    signatureVersion: "v1",
    parts: (message) => [
      message.conversationId,
      message.traceContext?.trace ?? "",
    ],
  },
  onRejected: (attributes, log) =>
    log.warn("turn.wake.queue_message.rejected", attributes),
  attributes: (message) => ({
    "gen_ai.conversation.id": message.conversationId,
  }),
});

export async function publishWake(
  ctx: Pick<EngineContext, "queue" | "queueSecret" | "tracer">,
  threadId: string,
  options: { delayMs?: number; idempotencyKey?: string } = {},
): Promise<void> {
  await wakeTopic.publish(ctx, { conversationId: threadId }, options);
}

export type RunWake = (
  message: { conversationId: string },
  metadata: QueueMessageMetadata,
) => Promise<void>;

export function createWakeConsumer(
  ctx: Pick<
    EngineContext,
    "queue" | "leaseMs" | "queueSecret" | "log" | "tracer"
  >,
  run: RunWake,
  options: { skip?: (metadata: QueueMessageMetadata) => boolean } = {},
): QueueConsumer {
  return wakeTopic.consumer(
    ctx,
    (message, metadata) =>
      run({ conversationId: message.conversationId }, metadata),
    options,
  );
}
