import type { AppContext } from "@/app/context-types";
/** Send and receive delayed cache warmup messages. */
import * as z from "zod";
import { logWarn } from "@/chat/logging";
import { queueCallback } from "@/chat/queue/callback";
import { type QueueMessageMetadata } from "@/chat/queue/provider";
import {
  QUEUE_SIGNATURE_MAX_AGE_MS,
  signQueueMessage,
  verifyQueueMessage,
} from "@/chat/queue/sign";
import { CACHE_WARMUP_QUEUE_TOPIC } from "@/chat/queue/topics";

const cacheWarmupMessageSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("warmup"),
      conversationId: z.string().min(1),
      cycle: z.number().int().positive(),
      generation: z.string().min(1),
      // When the cache that this warmup refreshes expires.
      cacheExpiresAtMs: z.number().int().positive(),
    })
    .strict(),
  // Closes an idle period that got no reply within the idle horizon. A
  // longer horizon sends one message per `IDLE_HORIZON_MS` step, so each
  // arrives within the signature age. Unset means the first step.
  z
    .object({
      kind: z.literal("horizon"),
      conversationId: z.string().min(1),
      generation: z.string().min(1),
      step: z.number().int().min(2).optional(),
    })
    .strict(),
]);

/** One scheduled step for one idle period of one Conversation. */
export type CacheWarmupMessage = z.output<typeof cacheWarmupMessageSchema>;

const cacheWarmupSign = {
  context: "junior.cache_warmup_queue.v1",
  schema: cacheWarmupMessageSchema,
  signatureVersion: "v1" as const,
  parts: (message: CacheWarmupMessage) => [
    message.kind,
    message.conversationId,
    message.generation,
    message.kind === "warmup"
      ? String(message.cycle)
      : message.step
        ? String(message.step)
        : "",
    message.kind === "warmup" ? String(message.cacheExpiresAtMs) : "",
  ],
};

/** Send a cache warming message that is delivered after `delayMs`. */
export async function sendCacheWarmup(
  app: Pick<AppContext, "config" | "queue">,
  message: CacheWarmupMessage,
  delayMs: number,
): Promise<void> {
  await app.queue.send(
    CACHE_WARMUP_QUEUE_TOPIC,
    signQueueMessage(app.config.secrets.juniorSecret, cacheWarmupSign, message),
    {
      delaySeconds: Math.max(0, Math.floor(delayMs / 1000)),
      // A late warmup cannot refresh an expired cache, so drop it. A late
      // horizon must still record its no-reply gap.
      retentionSeconds:
        message.kind === "warmup"
          ? Math.min(
              QUEUE_SIGNATURE_MAX_AGE_MS / 1000,
              Math.ceil(Math.max(0, delayMs) / 1000) + 120,
            )
          : QUEUE_SIGNATURE_MAX_AGE_MS / 1000,
      idempotencyKey: `cache-warmup_${message.generation}_${
        message.kind === "warmup"
          ? message.cycle
          : `${message.kind}${message.step ? `_${message.step}` : ""}`
      }`,
    },
  );
}

function logCacheWarmupRejected(
  reason: string,
  metadata: QueueMessageMetadata,
  error?: unknown,
): void {
  logWarn("cache_warming.queue_message.rejected", {
    "app.queue.consumer_group": metadata.consumerGroup,
    "app.queue.delivery_count": metadata.deliveryCount,
    "app.queue.message_id": metadata.messageId,
    "app.queue.reject_reason": reason,
    "app.queue.topic_name": metadata.topicName,
    ...(error instanceof Error
      ? { "exception.message": error.message }
      : undefined),
  });
}

function cacheWarmupCallback(
  app: Pick<
    AppContext,
    | "config"
    | "plugins"
    | "queue"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
    | "gatewayProviderCopies"
  >,
) {
  return queueCallback<CacheWarmupMessage>(app, {
    // A retry reaches the cache too late to help.
    maxDeliveries: 1,
    onRejected: logCacheWarmupRejected,
    run: async (message) => {
      const { runCacheWarmup } = await import("./warmup");
      await runCacheWarmup(app, message);
    },
    // The kill switch also drops warmups that were already queued.
    skip: () => !app.config.cacheWarmingEnabled,
    verify: (value) =>
      verifyQueueMessage(
        app.config.secrets.juniorSecret,
        cacheWarmupSign,
        value,
      ),
  });
}

/** Create the HTTP route for cache warmup messages. */
export function createVercelCacheWarmupCallback(
  app: Pick<
    AppContext,
    | "config"
    | "plugins"
    | "queue"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
    | "gatewayProviderCopies"
  >,
): (request: Request) => Promise<Response> {
  return cacheWarmupCallback(app).create();
}
