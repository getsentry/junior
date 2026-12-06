// The queue message that wakes a Conversation's Turn work. It holds only the
// Conversation id: the database owns the Turns, their order and their
// attempts, so a wake sent twice or late runs no step twice. Each wake runs
// in its own trace, which links to the span that published it.
import * as z from "zod";
import type {
  QueueConsumer,
  QueueMessageMetadata,
} from "@/chat/queue/provider";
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

/**
 * Sends a message that runs the Conversation's next steps. `idempotencyKey`
 * drops a second send with the same key.
 */
export async function publishWake(
  ctx: Pick<EngineContext, "queue" | "queueSecret" | "tracer">,
  conversationId: string,
  options: { delayMs?: number; idempotencyKey?: string } = {},
): Promise<void> {
  await wakeTopic.publish(ctx, { conversationId }, options);
}

/** Runs one wake inside the `queue.process` span. */
export type RunWake = (
  message: { conversationId: string },
  metadata: QueueMessageMetadata,
) => Promise<void>;

/**
 * Builds the queue consumer of wakes. It acknowledges a message with a bad or
 * expired signature and retries one that cannot be checked yet. `skip`
 * acknowledges a wake before that check. The host mounts the consumer on its
 * queue provider.
 */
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
