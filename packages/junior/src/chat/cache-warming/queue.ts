import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { GatewayProvidersContext } from "@/chat/gateway-providers/context";
import type { BaseContext } from "@/base-context";
import * as z from "zod";
import { logWarn } from "@/chat/logging";
import { queueCallback } from "@/chat/queue/callback";
import { type QueueMessageMetadata } from "@/queue/contract";
import {
  QUEUE_SIGNATURE_MAX_AGE_MS,
  signQueueMessage,
  verifyQueueMessage,
} from "@/queue/sign";
import { CACHE_WARMUP_QUEUE_TOPIC } from "@/chat/queue/topics";

const cacheWarmupMessageSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("warmup"),
      threadId: z.string().min(1),
      cycle: z.number().int().positive(),
      generation: z.string().min(1),
      cacheExpiresAtMs: z.number().int().positive(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("horizon"),
      threadId: z.string().min(1),
      generation: z.string().min(1),
      step: z.number().int().min(2).optional(),
    })
    .strict(),
]);

export type CacheWarmupMessage = z.output<typeof cacheWarmupMessageSchema>;

const cacheWarmupSign = {
  context: "junior.cache_warmup_queue.v1",
  schema: cacheWarmupMessageSchema,
  signatureVersion: "v1" as const,
  parts: (message: CacheWarmupMessage) => [
    message.kind,
    message.threadId,
    message.generation,
    message.kind === "warmup"
      ? String(message.cycle)
      : message.step
        ? String(message.step)
        : "",
    message.kind === "warmup" ? String(message.cacheExpiresAtMs) : "",
  ],
};

export async function sendCacheWarmup(
  app: Pick<BaseContext, "config" | "queue">,
  message: CacheWarmupMessage,
  delayMs: number,
): Promise<void> {
  await app.queue.send(
    CACHE_WARMUP_QUEUE_TOPIC,
    signQueueMessage(app.config.secrets.juniorSecret, cacheWarmupSign, message),
    {
      delaySeconds: Math.max(0, Math.floor(delayMs / 1000)),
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
  app: Pick<BaseContext, "config" | "sql" | "state" | "queue"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins" | "coreRegistrations"> &
    GatewayProvidersContext,
) {
  return queueCallback<CacheWarmupMessage>(app, {
    maxDeliveries: 1,
    onRejected: logCacheWarmupRejected,
    run: async (message) => {
      const { runCacheWarmup } = await import("./warmup");
      await runCacheWarmup(app, message);
    },
    skip: () => !app.config.cacheWarmingEnabled,
    verify: (value) =>
      verifyQueueMessage(
        app.config.secrets.juniorSecret,
        cacheWarmupSign,
        value,
      ),
  });
}

export function createVercelCacheWarmupCallback(
  app: Pick<BaseContext, "config" | "sql" | "state" | "queue"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins" | "coreRegistrations"> &
    GatewayProvidersContext,
): (request: Request) => Promise<Response> {
  return cacheWarmupCallback(app).create();
}
